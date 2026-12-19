import { describe, expect, it, vi } from "vitest";
import { parseServerEnv } from "@wpay/config";
import type { AppConfig } from "./config";
import type { PrismaService } from "./prisma.service";
import { RetentionService } from "./retention";

function build(options: {
  env?: Record<string, string>;
  models?: Record<string, Record<string, ReturnType<typeof vi.fn>>>;
  transaction?: (callback: (tx: Record<string, unknown>) => Promise<unknown>) => Promise<unknown>;
} = {}) {
  const methods = ["findMany", "count", "deleteMany"];
  const defaults = Object.fromEntries(
    [
      "walletNonce",
      "idempotencyKey",
      "refreshToken",
      "accountToken",
      "webhookDelivery",
      "notification",
      "indexerFailure",
      "indexedEvent",
    ].map((model) => [
      model,
      Object.fromEntries(
        methods.map((method) => {
          const implementation =
            method === "count"
              ? async () => 0
              : method === "deleteMany"
                ? async () => ({ count: 0 })
                : async () => [];
          return [method, vi.fn(implementation)];
        }),
      ),
    ]),
  ) as Record<string, Record<string, ReturnType<typeof vi.fn>>>;
  const prisma = {
    ...defaults,
    ...options.models,
    $transaction:
      options.transaction ??
      (async (callback: (tx: Record<string, unknown>) => Promise<unknown>) =>
        callback({})),
  };
  const env = parseServerEnv({
    DATABASE_URL: "postgresql://wpay:secret@localhost:5432/wpay",
    JWT_SECRET: "test-secret-that-is-long-enough-for-validation",
    ...options.env,
  }).env;
  return {
    prisma,
    service: new RetentionService(
      prisma as unknown as PrismaService,
      { env } as AppConfig,
    ),
  };
}

describe("RetentionService", () => {
  it("only selects terminal deliveries, read notifications, and resolved failures", async () => {
    const now = new Date("2026-12-20T12:00:00.000Z");
    const { prisma, service } = build();

    await service.run(now);

    expect(prisma.webhookDelivery.findMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: {
          status: "DELIVERED",
          deliveredAt: { lt: new Date("2026-09-21T12:00:00.000Z") },
        },
      }),
    );
    expect(prisma.webhookDelivery.findMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: {
          status: "FAILED",
          nextAttemptAt: { lt: new Date("2025-12-20T12:00:00.000Z") },
        },
      }),
    );
    expect(prisma.notification.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { readAt: { lt: new Date("2026-06-23T12:00:00.000Z") } },
      }),
    );
    expect(prisma.indexerFailure.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { resolvedAt: { lt: new Date("2026-09-21T12:00:00.000Z") } },
      }),
    );
    expect(prisma.accountToken.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          OR: [
            { expiresAt: { lt: new Date("2026-11-20T12:00:00.000Z") } },
            { consumedAt: { lt: new Date("2026-11-20T12:00:00.000Z") } },
          ],
        },
      }),
    );
  });

  it("reports bounded dry-run candidates without deleting", async () => {
    const walletNonce = {
      findMany: vi.fn(async () => []),
      count: vi.fn(async () => 12),
      deleteMany: vi.fn(async () => ({ count: 0 })),
    };
    const { service, prisma } = build({
      env: { RETENTION_DRY_RUN: "1", RETENTION_BATCH_SIZE: "2" },
      models: { walletNonce },
    });

    const report = await service.run(new Date("2026-12-20T12:00:00.000Z"));

    expect(report.steps.walletNonces).toMatchObject({
      scanned: 12,
      deleted: 0,
      wouldDelete: 12,
      remaining: 12,
      limited: true,
      dryRun: true,
    });
    expect(walletNonce.deleteMany).not.toHaveBeenCalled();
    expect(prisma.webhookDelivery.deleteMany).not.toHaveBeenCalled();
  });

  it("limits each table to its configured number of batches per pass", async () => {
    const walletNonce = {
      findMany: vi.fn().mockResolvedValue([{ id: "n_1" }, { id: "n_2" }]),
      count: vi.fn().mockResolvedValue(1),
      deleteMany: vi.fn().mockResolvedValue({ count: 2 }),
    };
    const { service } = build({
      env: {
        RETENTION_BATCH_SIZE: "2",
        RETENTION_MAX_BATCHES_PER_RUN: "1",
      },
      models: { walletNonce },
    });

    const report = await service.run();

    expect(walletNonce.findMany).toHaveBeenCalledOnce();
    expect(walletNonce.deleteMany).toHaveBeenCalledOnce();
    expect(report.steps.walletNonces).toMatchObject({
      scanned: 2,
      deleted: 2,
      remaining: 1,
      limited: true,
    });
  });

  it("only removes a refresh-token family after every token has expired past retention", async () => {
    const refreshToken = {
      findMany: vi.fn().mockResolvedValue([{ familyId: "expired-family" }, { familyId: "live-family" }]),
      count: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        if ("gte" in (where.expiresAt as object)) return where.familyId === "live-family" ? 1 : 0;
        if (where.familyId === "expired-family") return 2;
        return 2;
      }),
      deleteMany: vi.fn().mockResolvedValue({ count: 2 }),
    };
    const { service } = build({ models: { refreshToken } });

    await service.run(new Date("2026-12-20T12:00:00.000Z"));

    expect(refreshToken.deleteMany).toHaveBeenCalledWith({
      where: {
        familyId: "expired-family",
        expiresAt: { lt: new Date("2026-11-20T12:00:00.000Z") },
      },
    });
    expect(refreshToken.deleteMany).toHaveBeenCalledTimes(1);
  });

  it("archives old events while preserving the replay identity and payload", async () => {
    const event = {
      id: "event_1",
      contractId: "C_ARCHIVE",
      ledger: 42,
      txHash: "a".repeat(64),
      eventIndex: "event-index-1",
      kind: "payment",
      payload: { kind: "payment", value: "500" },
      processedAt: new Date("2025-01-01T00:00:00.000Z"),
    };
    const indexedEvent = {
      findMany: vi.fn().mockResolvedValueOnce([event]).mockResolvedValue([]),
      count: vi.fn().mockResolvedValueOnce(1).mockResolvedValue(0),
      deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
    };
    const archiveCreate = vi.fn().mockResolvedValue({ count: 1 });
    const executeRaw = vi.fn().mockResolvedValue(0);
    const { service } = build({
      models: { indexedEvent },
      transaction: async (callback) =>
        callback({
          $executeRaw: executeRaw,
          indexedEvent: {
            findUnique: vi.fn().mockResolvedValue(event),
            deleteMany: indexedEvent.deleteMany,
          },
          indexedEventArchive: { createMany: archiveCreate },
        }),
    });

    const report = await service.run(new Date("2026-12-20T12:00:00.000Z"));

    expect(report.steps.indexedEvents).toMatchObject({ archived: 1, remaining: 0 });
    expect(archiveCreate).toHaveBeenCalledWith({
      data: [{ ...event, archivedAt: expect.any(Date) }],
      skipDuplicates: true,
    });
    expect(indexedEvent.deleteMany).toHaveBeenCalledWith({
      where: { id: event.id, processedAt: { lt: new Date("2025-12-20T12:00:00.000Z") } },
    });
    expect(executeRaw).toHaveBeenCalledOnce();
  });

  it("surfaces a cleanup failure and continues independent steps", async () => {
    const walletNonce = {
      findMany: vi.fn().mockRejectedValue(new Error("database unavailable")),
      count: vi.fn().mockResolvedValue(0),
      deleteMany: vi.fn(),
    };
    const idempotencyKey = {
      findMany: vi.fn().mockResolvedValue([]),
      count: vi.fn().mockResolvedValue(0),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
    };
    const { service } = build({ models: { walletNonce, idempotencyKey } });

    const report = await service.run();

    expect(report.ok).toBe(false);
    expect(report.steps.walletNonces?.error).toBe("database unavailable");
    expect(idempotencyKey.findMany).toHaveBeenCalled();
  });
});
