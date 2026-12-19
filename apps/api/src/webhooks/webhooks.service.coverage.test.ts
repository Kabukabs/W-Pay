import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../config";
import type { AuditService } from "../audit.service";
import type { PrismaService } from "../prisma.service";
import { WebhookSecretsService } from "./webhook-secrets";
import { WebhooksService } from "./webhooks.service";

const KEY = "a".repeat(64);
const OLD_KEY = "b".repeat(64);
const ACTOR = { id: "owner_1", role: "USER", viaApiKey: false } as never;
const STRANGER = { id: "other", role: "USER", viaApiKey: false } as never;
const MERCHANT = { id: "merchant_1", ownerUserId: "owner_1" };
const resolver = async () => [{ address: "93.184.216.34", family: 4 as const }];

function encryptedRow(secrets: WebhookSecretsService, secret: string, overrides: Record<string, unknown> = {}) {
  return {
    id: "ep_1",
    merchantId: MERCHANT.id,
    url: "https://hooks.example.com/wpay",
    events: ["payment.settled"],
    active: true,
    deletedAt: null,
    createdAt: new Date("2026-12-01T00:00:00.000Z"),
    secret: null,
    ...secrets.encrypt(secret),
    previousSecretCiphertext: null as string | null,
    previousSecretIv: null as string | null,
    previousSecretTag: null as string | null,
    previousSecretKeyVersion: null as string | null,
    previousSecretExpiresAt: null as Date | null,
    ...overrides,
  };
}

describe("webhooks service coverage paths", () => {
  afterEach(() => {
    delete process.env.WEBHOOK_WORKER;
  });

  it("lists endpoints for an authorized merchant and rejects unknown or forbidden merchants", async () => {
    const row = {
      id: "ep_1",
      merchantId: MERCHANT.id,
      url: "https://hooks.example.com/wpay",
      events: ["payment.settled"],
      active: true,
      createdAt: new Date("2026-12-01T00:00:00.000Z"),
    };
    const findMany = vi.fn(async () => [row]);
    const prisma = {
      merchant: {
        findUnique: vi.fn(async (args: { where: { id: string } }) =>
          args.where.id === MERCHANT.id ? MERCHANT : null,
        ),
      },
      webhookEndpoint: { findMany },
    } as unknown as PrismaService;
    const service = new WebhooksService(
      prisma,
      { env: { NODE_ENV: "test" } } as unknown as AppConfig,
      { record: vi.fn() } as unknown as AuditService,
      resolver,
    );

    await expect(service.list(ACTOR, MERCHANT.id)).resolves.toEqual({
      items: [
        {
          id: "ep_1",
          merchantId: MERCHANT.id,
          url: "https://hooks.example.com/wpay",
          events: ["payment.settled"],
          active: true,
          createdAt: "2026-12-01T00:00:00.000Z",
        },
      ],
      nextCursor: null,
    });
    await expect(service.list(ACTOR, "missing")).rejects.toThrow(/merchant not found/);
    await expect(service.list(STRANGER, MERCHANT.id)).rejects.toThrow(/forbidden|owner|access/i);
  });

  it("reports concurrent rotation conflicts and migrates plaintext secrets during rotation", async () => {
    const config = {
      env: {
        NODE_ENV: "test",
        WEBHOOK_SECRET_ENCRYPTION_KEY: KEY,
        WEBHOOK_SECRET_KEY_VERSION: "v1",
      },
    } as unknown as AppConfig;
    const secrets = new WebhookSecretsService(config.env);
    const plaintextRow = {
      ...encryptedRow(secrets, "unused"),
      secret: "whsec_plaintext",
      secretCiphertext: null,
      secretIv: null,
      secretTag: null,
      secretKeyVersion: null,
    };
    const update = vi.fn(async () => undefined);
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const prisma = {
      webhookEndpoint: {
        findUnique: vi.fn(async () => ({ ...plaintextRow, merchant: MERCHANT })),
        update,
        updateMany,
      },
    } as unknown as PrismaService;
    const service = new WebhooksService(
      prisma,
      config,
      { record: vi.fn(async () => undefined) } as unknown as AuditService,
      resolver,
    );

    const rotated = await service.rotateSecret(ACTOR, "ep_1");
    expect(update).toHaveBeenCalledWith({
      where: { id: "ep_1" },
      data: expect.objectContaining({ secret: null, secretKeyVersion: "v1" }),
    });
    expect(rotated.secret).toMatch(/^whsec_/);
    expect(secrets.decrypt({
      secretCiphertext: updateMany.mock.calls[0]?.[0]?.data?.previousSecretCiphertext,
      secretIv: updateMany.mock.calls[0]?.[0]?.data?.previousSecretIv,
      secretTag: updateMany.mock.calls[0]?.[0]?.data?.previousSecretTag,
      secretKeyVersion: updateMany.mock.calls[0]?.[0]?.data?.previousSecretKeyVersion,
    })).toBe("whsec_plaintext");

    updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(service.rotateSecret(ACTOR, "ep_1")).rejects.toThrow(/changed concurrently/);
  });

  it("rejects retries for inactive endpoints and unexpected statuses", async () => {
    const baseDelivery = {
      id: "del_1",
      endpointId: "ep_1",
      status: "FAILED",
      attempts: 1,
      responseStatus: null,
      lastError: "boom",
      nextAttemptAt: new Date(),
      deliveredAt: null,
      endpoint: { id: "ep_1", merchant: MERCHANT, active: false, deletedAt: null },
    };
    const prisma = {
      webhookDelivery: {
        findUnique: vi.fn(async () => baseDelivery),
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
    } as unknown as PrismaService;
    const service = new WebhooksService(
      prisma,
      { env: { NODE_ENV: "test" } } as unknown as AppConfig,
      { record: vi.fn() } as unknown as AuditService,
    );
    await expect(service.retry(ACTOR, "del_1")).rejects.toThrow(/inactive webhook endpoint/);

    const weird = {
      ...baseDelivery,
      status: "CANCELLED",
      endpoint: { ...baseDelivery.endpoint, active: true },
    };
    prisma.webhookDelivery.findUnique = vi.fn(async (args: { select?: unknown }) =>
      args?.select ? { id: "del_1", status: "CANCELLED" } : weird,
    ) as never;
    await expect(service.retry(ACTOR, "del_1")).rejects.toThrow(/from status CANCELLED/);
  });

  it("swallows enqueue failures with a warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const prisma = {
      webhookEndpoint: {
        findMany: vi.fn(async () => {
          throw new Error("db unavailable");
        }),
      },
    } as unknown as PrismaService;
    const service = new WebhooksService(prisma, { env: { NODE_ENV: "test" } } as unknown as AppConfig);
    await expect(
      service.enqueueForMerchant("m_1", "payment.settled", { id: "p_1" }, "key"),
    ).resolves.toBeUndefined();
    warn.mockRestore();
  });

  it("initializes, backfills secrets across pages, and starts the worker timer", async () => {
    const config = {
      env: {
        NODE_ENV: "production",
        WEBHOOK_SECRET_ENCRYPTION_KEY: KEY,
        WEBHOOK_SECRET_KEY_VERSION: "v1",
      },
    } as unknown as AppConfig;
    const secrets = new WebhookSecretsService(config.env);
    const rows = Array.from({ length: 100 }, (_, index) => ({
      ...encryptedRow(secrets, "unused"),
      id: `ep_${index}`,
      secret: `whsec_${index}`,
      secretCiphertext: null,
      secretIv: null,
      secretTag: null,
      secretKeyVersion: null,
    }));
    const findMany = vi.fn(async (args: { cursor?: { id: string } }) =>
      args.cursor ? [] : rows,
    );
    const update = vi.fn(async () => undefined);
    const prisma = {
      webhookEndpoint: { findMany, update, findFirst: vi.fn(async () => null) },
    } as unknown as PrismaService;
    const service = new WebhooksService(
      prisma,
      config,
      { record: vi.fn() } as unknown as AuditService,
      resolver,
    );
    await service.onModuleInit();
    expect(update).toHaveBeenCalledTimes(100);
    expect(findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: { id: "ep_99" }, skip: 1, take: 100 }),
    );
    const timer = (service as unknown as { timer?: NodeJS.Timeout }).timer;
    expect(timer).toBeDefined();
    clearInterval(timer);

    process.env.WEBHOOK_WORKER = "off";
    await expect(service.onModuleInit()).resolves.toBeUndefined();
  });

  it("guards startup when endpoints exist without an active encryption key", async () => {
    const prisma = {
      webhookEndpoint: { findFirst: vi.fn(async () => ({ id: "ep_1" })) },
    } as unknown as PrismaService;
    const service = new WebhooksService(
      prisma,
      { env: { NODE_ENV: "production" } } as unknown as AppConfig,
      { record: vi.fn() } as unknown as AuditService,
    );
    await expect(service.onModuleInit()).rejects.toThrow(/WEBHOOK_SECRET_ENCRYPTION_KEY/);

    process.env.WEBHOOK_WORKER = "off";
    prisma.webhookEndpoint.findFirst = vi.fn(async () => null) as never;
    await expect(service.onModuleInit()).resolves.toBeUndefined();
    const testService = new WebhooksService(
      { webhookEndpoint: { findFirst: vi.fn() } } as unknown as PrismaService,
      { env: { NODE_ENV: "test" } } as unknown as AppConfig,
    );
    await expect(testService.onModuleInit()).resolves.toBeUndefined();
  });

  it("re-encrypts previous secrets and clears expired predecessors", async () => {
    const config = {
      env: {
        NODE_ENV: "test",
        WEBHOOK_SECRET_ENCRYPTION_KEY: KEY,
        WEBHOOK_SECRET_KEY_VERSION: "v1",
        WEBHOOK_SECRET_PREVIOUS_ENCRYPTION_KEY: OLD_KEY,
        WEBHOOK_SECRET_PREVIOUS_KEY_VERSION: "v0",
      },
    } as unknown as AppConfig;
    const secrets = new WebhookSecretsService(config.env);
    const previousSecrets = new WebhookSecretsService({
      WEBHOOK_SECRET_ENCRYPTION_KEY: OLD_KEY,
      WEBHOOK_SECRET_KEY_VERSION: "v0",
    });
    const encryptedOld = previousSecrets.encrypt("whsec_old");
    const update = vi.fn(async () => undefined);
    const prisma = {
      webhookEndpoint: { update },
    } as unknown as PrismaService;
    const service = new WebhooksService(
      prisma,
      config,
      { record: vi.fn() } as unknown as AuditService,
    );
    const signingSecrets = (
      service as unknown as {
        signingSecrets: (endpoint: Record<string, unknown>) => Promise<string[]>;
      }
    ).signingSecrets.bind(service);

    const row = encryptedRow(secrets, "whsec_current", {
      previousSecretCiphertext: encryptedOld.secretCiphertext,
      previousSecretIv: encryptedOld.secretIv,
      previousSecretTag: encryptedOld.secretTag,
      previousSecretKeyVersion: "v0",
      previousSecretExpiresAt: new Date(Date.now() + 60_000),
    });
    await expect(signingSecrets(row)).resolves.toEqual(["whsec_current", "whsec_old"]);
    expect(update).toHaveBeenCalledWith({
      where: { id: "ep_1" },
      data: expect.objectContaining({ previousSecretKeyVersion: "v1" }),
    });

    const expiredRow = encryptedRow(secrets, "whsec_current", {
      previousSecretCiphertext: encryptedOld.secretCiphertext,
      previousSecretIv: encryptedOld.secretIv,
      previousSecretTag: encryptedOld.secretTag,
      previousSecretKeyVersion: "v0",
      previousSecretExpiresAt: new Date(Date.now() - 60_000),
    });
    await expect(signingSecrets(expiredRow)).resolves.toEqual(["whsec_current"]);
    expect(update).toHaveBeenLastCalledWith({
      where: { id: "ep_1" },
      data: expect.objectContaining({
        previousSecretCiphertext: null,
        previousSecretExpiresAt: null,
      }),
    });

    const plaintextRow = {
      ...encryptedRow(secrets, "unused"),
      secret: "whsec_plain",
      secretCiphertext: null,
      secretIv: null,
      secretTag: null,
      secretKeyVersion: null,
    };
    await expect(signingSecrets(plaintextRow)).resolves.toEqual(["whsec_plain"]);
    expect(update).toHaveBeenLastCalledWith({
      where: { id: "ep_1" },
      data: expect.objectContaining({ secret: null, secretKeyVersion: "v1" }),
    });
  });
});
