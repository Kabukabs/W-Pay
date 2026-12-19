/**
 * Webhook delivery integration tests. A real HTTP server stands in for the
 * merchant endpoint, so signatures, retries and dead-lettering are exercised
 * end to end against PostgreSQL and the production delivery code.
 *
 * Skipped without DATABASE_URL, like the other database suites.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Keypair } from "@stellar/stellar-sdk";
import { verifyWebhook } from "@wpay/shared";
import type { PrismaClient } from "@wpay/database";
import { WebhookSecretsService } from "./webhook-secrets";
import { WebhooksService } from "./webhooks.service";

const hasDatabase = Boolean(process.env.DATABASE_URL);
const run = `wh${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

interface Captured {
  body: string;
  signature: string;
  timestamp: string;
}

describe.skipIf(!hasDatabase)("webhook delivery", () => {
  let prisma: PrismaClient;
  let service: WebhooksService;
  let server: Server;
  let baseUrl = "";
  let merchantId = "";
  let userId = "";
  let outsiderId = "";

  /** Responses the fake merchant endpoint returns, in order. */
  let responses: number[] = [200];
  const captured: Captured[] = [];

  const config = {
    env: {
      NODE_ENV: "test",
      WEBHOOK_MAX_ATTEMPTS: 2,
      WEBHOOK_TIMEOUT_MS: 5_000,
      WEBHOOK_SECRET_ENCRYPTION_KEY: "c".repeat(64),
      WEBHOOK_SECRET_KEY_VERSION: "v1",
      WEBHOOK_SECRET_ROTATION_GRACE_HOURS: 24,
    },
  } as never;
  const secretService = new WebhookSecretsService(config.env);

  beforeAll(async () => {
    // The fake merchant endpoint below listens on loopback; the SSRF guard is
    // exercised separately and by default refuses private targets.
    process.env.WEBHOOK_ALLOW_PRIVATE_TARGETS = "1";
    ({ prisma } = await import("@wpay/database"));

    server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        captured.push({
          body: Buffer.concat(chunks).toString("utf8"),
          signature: String(request.headers["x-wpay-signature"] ?? ""),
          timestamp: String(request.headers["x-wpay-timestamp"] ?? ""),
        });
        const status = responses.shift() ?? 500;
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify({ received: status < 300 }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    service = new WebhooksService(
      prisma as never,
      config,
      undefined,
      async () => [{ address: "93.184.216.34", family: 4 }],
    );
    // The worker timer is started by Nest's lifecycle hook, not by us.
    expect(service.maxAttempts).toBe(2);

    const owner = await prisma.user.create({
      data: { email: `webhook.${run}@wpay.test`, passwordHash: "x", role: "USER" },
    });
    userId = owner.id;
    const merchant = await prisma.merchant.create({
      data: {
        name: `Webhook ${run}`,
        ownerAddress: Keypair.random().publicKey(),
        settlementAddress: Keypair.random().publicKey(),
        ownerUserId: owner.id,
        status: "ACTIVE",
      },
    });
    merchantId = merchant.id;

    const outsider = await prisma.user.create({
      data: { email: `outsider.${run}@wpay.test`, passwordHash: "x", role: "USER" },
    });
    outsiderId = outsider.id;
  }, 60_000);

  afterAll(async () => {
    if (!prisma) return;
    await prisma.webhookDelivery.deleteMany({ where: { endpoint: { merchantId } } });
    await prisma.webhookEndpoint.deleteMany({ where: { merchantId } });
    await prisma.auditLog.deleteMany({ where: { actorId: { in: [userId, outsiderId] } } });
    await prisma.merchant.deleteMany({ where: { id: merchantId } });
    await prisma.user.deleteMany({ where: { id: { in: [userId, outsiderId] } } });
    await new Promise<void>((resolve) => server?.close(() => resolve()));
  }, 60_000);

  // Every test starts with an empty delivery queue so the scripted HTTP
  // responses and drain() counts belong to that test alone.
  beforeEach(async () => {
    await prisma.webhookDelivery.deleteMany({ where: { endpoint: { merchantId } } });
    await prisma.webhookEndpoint.deleteMany({ where: { merchantId } });
    await prisma.auditLog.deleteMany({ where: { actorId: { in: [userId, outsiderId] } } });
    responses = [];
    captured.length = 0;
  });

  async function endpoint(
    events: string[] = ["payment.settled"],
    url = `${baseUrl}/hook`,
  ) {
    const secret = `whsec_${run}${Math.random().toString(36).slice(2, 10)}`;
    const row = await prisma.webhookEndpoint.create({
      data: {
        merchantId,
        url,
        secret: null,
        ...secretService.encrypt(secret),
        events,
        active: true,
      },
    });
    return row;
  }

  it("refuses to register an internal webhook target", async () => {
    const owner = { id: userId, role: "USER" as const, viaApiKey: false };
    await expect(
      service.create(owner as never, {
        merchantId,
        url: "http://127.0.0.1/hook",
        events: ["payment.settled"],
      }),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      service.create(owner as never, {
        merchantId,
        url: "http://169.254.169.254/latest/meta-data",
        events: ["payment.settled"],
      }),
    ).rejects.toMatchObject({ status: 400 });

    const stored = await prisma.webhookEndpoint.count({ where: { merchantId } });
    expect(stored).toBe(0);
  });

  it("blocks delivery when the stored target is no longer safe", async () => {
    const target = await endpoint(["payment.settled"], "http://10.0.0.5/hook");
    await service.enqueueForMerchant(merchantId, "payment.settled", { paymentId: "ssrf" });
    const target = await prisma.webhookEndpoint.create({
      data: {
        merchantId,
        url: "http://10.0.0.5/hook",
        secret: `whsec_${run}private`,
        events: ["payment.settled"],
        active: true,
      },
    });
    await service.enqueueForMerchant(merchantId, "payment.settled", { paymentId: "ssrf" }, "ssrf");

    delete process.env.WEBHOOK_ALLOW_PRIVATE_TARGETS;
    try {
      expect(await service.drain()).toBe(0);
    } finally {
      process.env.WEBHOOK_ALLOW_PRIVATE_TARGETS = "1";
    }

    const delivery = await prisma.webhookDelivery.findFirst({ where: { endpointId: target.id } });
    expect(delivery?.status).toBe("PENDING");
    expect(delivery?.attempts).toBe(1);
    expect(delivery?.lastError).toContain("not allowed");
  });

  it("only queues deliveries for endpoints subscribed to the event", async () => {
    const subscribed = await endpoint(["payment.settled"]);
    await endpoint(["refund.approved"]);

    await service.enqueueForMerchant(merchantId, "payment.settled", { paymentId: "p1" }, "p1");

    const queued = await prisma.webhookDelivery.findMany({
      where: { endpoint: { merchantId } },
      select: { endpointId: true, status: true },
    });
    expect(queued).toHaveLength(1);
    expect(queued[0]!.endpointId).toBe(subscribed.id);
    expect(queued[0]!.status).toBe("PENDING");
  });

  it("delivers with an HMAC signature the merchant can verify", async () => {
    const target = await endpoint();
    responses = [200];
    captured.length = 0;
    await service.enqueueForMerchant(merchantId, "payment.settled", { paymentId: "abc" }, "abc");

    const delivered = await service.drain();
    expect(delivered).toBeGreaterThanOrEqual(1);

    // The most recent capture belongs to this endpoint's delivery.
    const last = captured[captured.length - 1]!;
    const body = JSON.parse(last.body) as { event: string; data: { paymentId: string } };
    expect(body.event).toBe("payment.settled");
    expect(body.data.paymentId).toBe("abc");

    await expect(
      verifyWebhook({
        body: last.body,
        secret: secretService.decrypt(target),
        signature: last.signature,
        timestamp: last.timestamp,
      }),
    ).resolves.toBe(true);

    // A different secret must not verify.
    await expect(
      verifyWebhook({
        body: last.body,
        secret: "whsec_wrong",
        signature: last.signature,
        timestamp: last.timestamp,
      }),
    ).resolves.toBe(false);

    // A tampered body must not verify either.
    await expect(
      verifyWebhook({
        body: last.body.replace("abc", "xyz"),
        secret: secretService.decrypt(target),
        signature: last.signature,
        timestamp: last.timestamp,
      }),
    ).resolves.toBe(false);

    const delivery = await prisma.webhookDelivery.findFirst({
      where: { endpointId: target.id },
    });
    expect(delivery?.status).toBe("DELIVERED");
    expect(delivery?.attempts).toBe(1);
    expect(delivery?.responseStatus).toBe(200);
    expect(delivery?.deliveredAt).toBeInstanceOf(Date);
  });

  it("creates encrypted secrets and rotates them with an overlap signature", async () => {
    const owner = { id: userId, role: "USER" as const, viaApiKey: false };
    const created = await service.create(owner as never, {
      merchantId,
      url: "https://hooks.example.com/wpay",
      events: ["payment.settled"],
    });
    const createdRow = await prisma.webhookEndpoint.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(createdRow.secret).toBeNull();
    expect(createdRow.secretCiphertext).not.toContain(created.secret);
    expect(secretService.decrypt(createdRow)).toBe(created.secret);

    await service.update(owner as never, created.id, {
      url: "https://hooks.example.com/updated",
      active: false,
    });
    await expect(
      service.update(owner as never, created.id, { url: "http://127.0.0.1/private" }),
    ).rejects.toMatchObject({ status: 400 });
    await service.update(owner as never, created.id, { active: true });

    const target = await endpoint();
    const oldSecret = secretService.decrypt(target);
    const rotated = await service.rotateSecret(owner as never, target.id);
    responses = [200];
    await service.enqueueForMerchant(merchantId, "payment.settled", { paymentId: "rotate" });
    expect(await service.drain()).toBe(1);
    const last = captured[captured.length - 1]!;

    for (const secret of [oldSecret, rotated.secret]) {
      await expect(
        verifyWebhook({
          body: last.body,
          secret,
          signature: last.signature,
          timestamp: last.timestamp,
        }),
      ).resolves.toBe(true);
    }

    const saved = await prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: target.id } });
    expect(saved.secret).toBeNull();
    expect(saved.previousSecretExpiresAt?.toISOString()).toBe(
      rotated.previousSecretExpiresAt,
    );
    const rotationLog = await prisma.auditLog.findFirst({
      where: { action: "webhook.secret.rotated", entityId: target.id },
    });
    expect(JSON.stringify(rotationLog?.metadata)).not.toContain(oldSecret);
    expect(JSON.stringify(rotationLog?.metadata)).not.toContain(rotated.secret);
  });

  it("soft-deletes endpoints and retains delivery history with an audit record", async () => {
    const target = await endpoint();
    await service.enqueueForMerchant(merchantId, "payment.settled", { paymentId: "history" });
    const before = await prisma.webhookDelivery.count({ where: { endpointId: target.id } });
    const owner = { id: userId, role: "USER" as const, viaApiKey: false };
    await service.remove(owner as never, target.id);
    const saved = await prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: target.id } });

    expect(saved.active).toBe(false);
    expect(saved.deletedAt).toBeInstanceOf(Date);
    expect(await prisma.webhookDelivery.count({ where: { endpointId: target.id } })).toBe(before);
    expect(
      await prisma.auditLog.count({
        where: { action: "webhook.deleted", entityId: target.id, actorId: userId },
      }),
    ).toBe(1);
  });

  it("claims each delivery once when two workers drain concurrently", async () => {
    await endpoint();
    responses = [200, 200];
    await service.enqueueForMerchant(merchantId, "payment.settled", { paymentId: "once" }, "once");

    const other = new WebhooksService(prisma as never, config);
    await Promise.all([service.drain(), other.drain()]);

    expect(captured).toHaveLength(1);
  });

  it("retries a failing endpoint and then dead-letters it", async () => {
    const target = await endpoint();
    responses = [500, 500];
    await service.enqueueForMerchant(merchantId, "payment.settled", { paymentId: "retry" }, "retry");

    // First attempt fails and schedules a backoff.
    expect(await service.drain()).toBe(0);
    let delivery = await prisma.webhookDelivery.findFirst({ where: { endpointId: target.id } });
    expect(delivery?.status).toBe("PENDING");
    expect(delivery?.attempts).toBe(1);
    expect(delivery?.lastError).toBe("HTTP 500");

    // Simulate the backoff elapsing so the next drain picks it up again.
    await prisma.webhookDelivery.update({
      where: { id: delivery!.id },
      data: { nextAttemptAt: new Date(Date.now() - 1) },
    });

    // Second attempt reaches maxAttempts and is dead-lettered as FAILED.
    expect(await service.drain()).toBe(0);
    delivery = await prisma.webhookDelivery.findFirst({ where: { endpointId: target.id } });
    expect(delivery?.status).toBe("FAILED");
    expect(delivery?.attempts).toBe(2);

    // A FAILED delivery is not picked up again by the drain loop.
    expect(await service.drain()).toBe(0);
  });

  it("requeues a dead-lettered delivery through retry(), preserving diagnostics and auditing the actor", async () => {
    const target = await endpoint();
    const row = await prisma.webhookDelivery.create({
      data: {
        endpointId: target.id,
        event: "payment.settled",
        payload: { paymentId: "dlq" },
        status: "FAILED",
        attempts: 6,
        responseStatus: 500,
        lastError: "HTTP 500",
        nextAttemptAt: new Date(),
      },
    });
    const actor = { id: userId, role: "ADMIN", viaApiKey: false } as never;

    const reset = await service.retry(actor, row.id);
    expect(reset.status).toBe("PENDING");
    expect(reset.attempts).toBe(6);
    expect(reset.lastError).toBe("HTTP 500");
    expect(reset.responseStatus).toBe(500);

    // The retry is audited with the actor, delivery, endpoint and prior diagnostics.
    const audit = await prisma.auditLog.findFirst({
      where: { action: "webhook.delivery.retry", entityId: row.id, actorId: userId },
    });
    expect(audit?.entity).toBe("WebhookDelivery");
    expect(audit?.metadata).toMatchObject({
      deliveryId: row.id,
      endpointId: target.id,
      merchantId,
      previous: { status: "FAILED", attempts: 6, lastError: "HTTP 500", responseStatus: 500 },
    });

    responses = [200];
    expect(await service.drain()).toBe(1);
    const after = await prisma.webhookDelivery.findUnique({ where: { id: row.id } });
    expect(after?.status).toBe("DELIVERED");
    expect(after?.attempts).toBe(7);
  });

  it("rejects retrying a DELIVERED delivery with 409 and leaves the row unchanged", async () => {
    const target = await endpoint();
    const deliveredAt = new Date("2026-12-01T00:01:00.000Z");
    const row = await prisma.webhookDelivery.create({
      data: {
        endpointId: target.id,
        event: "payment.settled",
        payload: { paymentId: "done" },
        status: "DELIVERED",
        attempts: 1,
        responseStatus: 200,
        nextAttemptAt: new Date("2026-12-01T00:00:00.000Z"),
        deliveredAt,
      },
    });
    const actor = { id: userId, role: "ADMIN", viaApiKey: false } as never;

    await expect(service.retry(actor, row.id)).rejects.toMatchObject({ status: 409 });
    const after = await prisma.webhookDelivery.findUnique({ where: { id: row.id } });
    expect(after?.status).toBe("DELIVERED");
    expect(after?.attempts).toBe(1);
    expect(after?.deliveredAt?.toISOString()).toBe(deliveredAt.toISOString());
    expect(after?.nextAttemptAt.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(await prisma.auditLog.count({ where: { action: "webhook.delivery.retry", entityId: row.id } })).toBe(0);
  });

  it("rejects retrying an in-flight PENDING delivery without clearing the claim timestamp", async () => {
    const target = await endpoint();
    const claim = new Date(Date.now() + 60_000);
    const row = await prisma.webhookDelivery.create({
      data: {
        endpointId: target.id,
        event: "payment.settled",
        payload: { paymentId: "inflight" },
        status: "PENDING",
        attempts: 1,
        lastError: "HTTP 500",
        nextAttemptAt: claim,
      },
    });
    const actor = { id: userId, role: "ADMIN", viaApiKey: false } as never;

    await expect(service.retry(actor, row.id)).rejects.toMatchObject({ status: 409 });
    const after = await prisma.webhookDelivery.findUnique({ where: { id: row.id } });
    expect(after?.status).toBe("PENDING");
    expect(after?.attempts).toBe(1);
    expect(after?.lastError).toBe("HTTP 500");
    expect(after?.nextAttemptAt.toISOString()).toBe(claim.toISOString());

    // The claim is still in its lease, so a worker must not pick it up early or duplicate it.
    responses = [200];
    expect(await service.drain()).toBe(0);
    expect(captured).toHaveLength(0);
  });

  it("allows only one concurrent retry to requeue and deliver a FAILED row once", async () => {
    const target = await endpoint();
    const row = await prisma.webhookDelivery.create({
      data: {
        endpointId: target.id,
        event: "payment.settled",
        payload: { paymentId: "concurrent" },
        status: "FAILED",
        attempts: 2,
        lastError: "HTTP 500",
        nextAttemptAt: new Date(),
      },
    });
    const actor = { id: userId, role: "ADMIN", viaApiKey: false } as never;
    responses = [200];

    const results = await Promise.allSettled([
      service.retry(actor, row.id),
      service.retry(actor, row.id),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect(await service.drain()).toBe(1);
    expect(captured).toHaveLength(1);
    const after = await prisma.webhookDelivery.findUnique({ where: { id: row.id } });
    expect(after?.status).toBe("DELIVERED");
  });

  it("rejects retrying a delivery belonging to another merchant", async () => {
    const target = await endpoint();
    const row = await prisma.webhookDelivery.create({
      data: {
        endpointId: target.id,
        event: "payment.settled",
        payload: { paymentId: "other" },
        status: "FAILED",
        attempts: 2,
        lastError: "HTTP 500",
      },
    });
    const outsider = { id: outsiderId, role: "USER", viaApiKey: false } as never;
    await expect(service.retry(outsider, row.id)).rejects.toMatchObject({ status: 403 });
    const after = await prisma.webhookDelivery.findUnique({ where: { id: row.id } });
    expect(after?.status).toBe("FAILED");
  });

  it("records a connection error as the failure reason", async () => {
    // Port 1 is reserved and refuses connections.
    const target = await endpoint(["payment.settled"], "http://127.0.0.1:1/hook");
    await service.enqueueForMerchant(merchantId, "payment.settled", { paymentId: "down" });
    const target = await prisma.webhookEndpoint.create({
      data: {
        merchantId,
        // Port 1 is reserved and refuses connections.
        url: "http://127.0.0.1:1/hook",
        secret: `whsec_${run}dead`,
        events: ["payment.settled"],
        active: true,
      },
    });
    await service.enqueueForMerchant(merchantId, "payment.settled", { paymentId: "down" }, "down");
    await service.drain();

    const delivery = await prisma.webhookDelivery.findFirst({ where: { endpointId: target.id } });
    expect(delivery?.status).toBe("PENDING");
    expect(delivery?.attempts).toBe(1);
    expect(delivery?.lastError).toBeTruthy();
    expect(delivery?.responseStatus).toBeNull();
  });
});
