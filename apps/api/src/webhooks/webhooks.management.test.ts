import { describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../config";
import type { AuditService } from "../audit.service";
import type { PrismaService } from "../prisma.service";
import { UpdateWebhookSchema } from "@wpay/types";
import { WebhookSecretsService } from "./webhook-secrets";
import { WebhooksService } from "./webhooks.service";

const KEY = "e".repeat(64);
const ACTOR = { id: "owner_1", role: "USER", viaApiKey: false } as never;
const MERCHANT = { id: "merchant_1", ownerUserId: "owner_1" };
const config = {
  env: {
    NODE_ENV: "test",
    WEBHOOK_SECRET_ENCRYPTION_KEY: KEY,
    WEBHOOK_SECRET_KEY_VERSION: "v1",
    WEBHOOK_SECRET_ROTATION_GRACE_HOURS: 24,
  },
} as unknown as AppConfig;
const resolver = async () => [{ address: "93.184.216.34", family: 4 as const }];

describe("webhook endpoint management", () => {
  it("requires non-empty updates and event subscriptions", () => {
    expect(UpdateWebhookSchema.safeParse({}).success).toBe(false);
    expect(UpdateWebhookSchema.safeParse({ events: [] }).success).toBe(false);
    expect(
      UpdateWebhookSchema.safeParse({ active: false, events: ["payment.settled"] }).success,
    ).toBe(true);
  });

  it("creates an encrypted secret and audits without including it", async () => {
    let stored: Record<string, unknown> = {};
    const create = vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
      stored = data;
      return { id: "endpoint_1", createdAt: new Date(), ...data };
    });
    const audit = { record: vi.fn(async () => undefined) };
    const prisma = {
      merchant: { findUnique: vi.fn(async () => MERCHANT) },
      webhookEndpoint: { create },
    } as unknown as PrismaService;
    const secrets = new WebhookSecretsService(config.env);
    const service = new WebhooksService(prisma, config, audit as unknown as AuditService, resolver);

    const endpoint = await service.create(ACTOR, {
      merchantId: MERCHANT.id,
      url: "https://hooks.example.com/wpay",
      events: ["payment.settled"],
    });

    expect(stored.secret).toBeNull();
    expect(stored.secretCiphertext).not.toContain(endpoint.secret);
    expect(
      secrets.decrypt({
        secretCiphertext: String(stored.secretCiphertext),
        secretIv: String(stored.secretIv),
        secretTag: String(stored.secretTag),
        secretKeyVersion: String(stored.secretKeyVersion),
      }),
    ).toBe(endpoint.secret);
    expect(JSON.stringify(audit.record.mock.calls)).not.toContain(endpoint.secret);
  });

  it("revalidates changed URLs and audits safe endpoint updates", async () => {
    let row = {
      id: "endpoint_1",
      merchantId: MERCHANT.id,
      url: "https://hooks.example.com/wpay",
      events: ["payment.settled"],
      active: true,
      createdAt: new Date(),
      deletedAt: null,
      merchant: MERCHANT,
    };
    const update = vi.fn(async ({ data }: { data: Partial<typeof row> }) => {
      row = { ...row, ...data };
      return row;
    });
    const prisma = {
      webhookEndpoint: {
        findUnique: vi.fn(async () => row),
        update,
      },
    } as unknown as PrismaService;
    const audit = { record: vi.fn(async () => undefined) };
    const service = new WebhooksService(prisma, config, audit as unknown as AuditService, resolver);

    await expect(
      service.update(ACTOR, row.id, { url: "http://127.0.0.1/private" }),
    ).rejects.toMatchObject({ status: 400 });
    expect(update).not.toHaveBeenCalled();

    await service.update(ACTOR, row.id, {
      url: "https://hooks.example.com/updated",
      events: ["invoice.paid"],
      active: false,
    });
    expect(row).toMatchObject({
      url: "https://hooks.example.com/updated",
      events: ["invoice.paid"],
      active: false,
    });
    expect(audit.record).toHaveBeenCalledWith(
      ACTOR,
      "webhook.updated",
      "WebhookEndpoint",
      row.id,
      expect.objectContaining({ changedFields: ["url", "events", "active"] }),
    );
  });

  it("rotates the current secret while retaining its encrypted predecessor", async () => {
    const secrets = new WebhookSecretsService(config.env);
    const previous = "whsec_previous";
    let row = {
      id: "endpoint_1",
      merchantId: MERCHANT.id,
      url: "https://hooks.example.com/wpay",
      events: ["payment.settled"],
      active: true,
      deletedAt: null,
      createdAt: new Date(),
      secret: null,
      ...secrets.encrypt(previous),
      previousSecretCiphertext: null as string | null,
      previousSecretIv: null as string | null,
      previousSecretTag: null as string | null,
      previousSecretKeyVersion: null as string | null,
      previousSecretExpiresAt: null as Date | null,
      merchant: MERCHANT,
    };
    const updateMany = vi.fn(
      async ({ data }: { data: Partial<typeof row> }) => {
        row = { ...row, ...data };
        return { count: 1 };
      },
    );
    const prisma = {
      webhookEndpoint: {
        findUnique: vi.fn(async () => row),
        updateMany,
      },
    } as unknown as PrismaService;
    const audit = { record: vi.fn(async () => undefined) };
    const service = new WebhooksService(prisma, config, audit as unknown as AuditService, resolver);

    const rotation = await service.rotateSecret(ACTOR, row.id);
    expect(row.secret).toBeNull();
    expect(secrets.decrypt(row)).toBe(rotation.secret);
    expect(
      secrets.decrypt({
        secretCiphertext: row.previousSecretCiphertext,
        secretIv: row.previousSecretIv,
        secretTag: row.previousSecretTag,
        secretKeyVersion: row.previousSecretKeyVersion,
      }),
    ).toBe(previous);
    expect(row.previousSecretExpiresAt?.toISOString()).toBe(
      rotation.previousSecretExpiresAt,
    );
    expect(JSON.stringify(audit.record.mock.calls)).not.toContain(rotation.secret);
  });
});
