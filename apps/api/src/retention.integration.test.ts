import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseServerEnv } from "@wpay/config";
import { PrismaService } from "./prisma.service";
import type { AppConfig } from "./config";
import { RetentionService } from "./retention";

const hasDatabase = Boolean(process.env.DATABASE_URL);
const prisma = new PrismaService();
const prefix = `retention-${randomUUID()}`;
const created = {
  nonceIds: [] as string[],
  idempotencyIds: [] as string[],
  userIds: [] as string[],
  accountTokenIds: [] as string[],
  notificationIds: [] as string[],
  failureIds: [] as string[],
};
const now = new Date();
const boundary = new Date(now.getTime() - 24 * 60 * 60 * 1_000);
const stale = new Date(boundary.getTime() - 24 * 60 * 60 * 1_000);
const future = new Date(now.getTime() + 24 * 60 * 60 * 1_000);
const config = {
  env: parseServerEnv({
    ...process.env,
    DATABASE_URL: process.env.DATABASE_URL || "postgresql://wpay:secret@localhost:5432/wpay",
    JWT_SECRET: "integration-test-secret-that-is-long-enough",
    WALLET_NONCE_RETENTION_DAYS: "1",
    ACCOUNT_TOKEN_RETENTION_DAYS: "1",
    IDEMPOTENCY_KEY_RETENTION_DAYS: "1",
    NOTIFICATION_READ_RETENTION_DAYS: "1",
    INDEXER_FAILURE_RETENTION_DAYS: "1",
    RETENTION_BATCH_SIZE: "20",
    RETENTION_MAX_BATCHES_PER_RUN: "2",
    RETENTION_DRY_RUN: "0",
  }).env,
} as AppConfig;
const retention = new RetentionService(prisma, config);

describe.skipIf(!hasDatabase)("RetentionService PostgreSQL integration", () => {
  beforeAll(async () => {
    await prisma.$connect();
  });

  afterAll(async () => {
    if (!hasDatabase) return;
    await prisma.walletNonce.deleteMany({ where: { id: { in: created.nonceIds } } });
    await prisma.idempotencyKey.deleteMany({ where: { id: { in: created.idempotencyIds } } });
    await prisma.accountToken.deleteMany({ where: { id: { in: created.accountTokenIds } } });
    await prisma.user.deleteMany({ where: { id: { in: created.userIds } } });
    await prisma.notification.deleteMany({ where: { id: { in: created.notificationIds } } });
    await prisma.indexerFailure.deleteMany({ where: { id: { in: created.failureIds } } });
    await prisma.$disconnect();
  });

  it("deletes only expired eligible rows, preserves the cutoff boundary and concurrent inserts, and reports counts", async () => {
    const user = await prisma.user.create({
      data: {
        email: `${prefix}@wpay.test`,
        passwordHash: "integration-test",
        emailVerifiedAt: now,
      },
    });
    created.userIds.push(user.id);
    const staleAccountToken = await prisma.accountToken.create({
      data: {
        userId: user.id,
        type: "PASSWORD_RESET",
        tokenHash: `${prefix}-stale`,
        expiresAt: stale,
      },
    });
    created.accountTokenIds.push(staleAccountToken.id);
    const boundaryAccountToken = await prisma.accountToken.create({
      data: {
        userId: user.id,
        type: "EMAIL_VERIFICATION",
        tokenHash: `${prefix}-boundary`,
        expiresAt: boundary,
      },
    });
    created.accountTokenIds.push(boundaryAccountToken.id);

    const staleNonce = await prisma.walletNonce.create({
      data: { address: `${prefix}-address`, nonce: `${prefix}-nonce-stale`, expiresAt: stale },
    });
    created.nonceIds.push(staleNonce.id);
    const boundaryNonce = await prisma.walletNonce.create({
      data: { address: `${prefix}-address`, nonce: `${prefix}-nonce-boundary`, expiresAt: boundary },
    });
    created.nonceIds.push(boundaryNonce.id);

    const staleKey = await prisma.idempotencyKey.create({
      data: {
        scope: prefix,
        key: "stale",
        requestHash: "stale-request",
        expiresAt: stale,
      },
    });
    created.idempotencyIds.push(staleKey.id);
    const boundaryKey = await prisma.idempotencyKey.create({
      data: {
        scope: prefix,
        key: "boundary",
        requestHash: "boundary-request",
        expiresAt: boundary,
      },
    });
    created.idempotencyIds.push(boundaryKey.id);

    const oldRead = await prisma.notification.create({
      data: { title: prefix, body: "old read notification", readAt: stale },
    });
    created.notificationIds.push(oldRead.id);
    const unread = await prisma.notification.create({
      data: { title: prefix, body: "unread notification" },
    });
    created.notificationIds.push(unread.id);

    const resolvedFailure = await prisma.indexerFailure.create({
      data: {
        contractId: `${prefix}-resolved`,
        eventIndex: "event-1",
        txHash: "a".repeat(64),
        ledger: 1,
        kind: "payment",
        reason: "resolved test failure",
        resolvedAt: stale,
      },
    });
    created.failureIds.push(resolvedFailure.id);
    const unresolvedFailure = await prisma.indexerFailure.create({
      data: {
        contractId: `${prefix}-unresolved`,
        eventIndex: "event-2",
        txHash: "b".repeat(64),
        ledger: 2,
        kind: "payment",
        reason: "unresolved test failure",
      },
    });
    created.failureIds.push(unresolvedFailure.id);

    const [report, concurrentNonce] = await Promise.all([
      retention.run(now),
      prisma.walletNonce.create({
        data: {
          address: `${prefix}-address`,
          nonce: `${prefix}-nonce-concurrent`,
          expiresAt: future,
        },
      }),
    ]);
    created.nonceIds.push(concurrentNonce.id);

    expect(report.ok).toBe(true);
    expect(report.steps.walletNonces?.deleted).toBeGreaterThanOrEqual(1);
    expect(report.steps.idempotencyKeys?.deleted).toBeGreaterThanOrEqual(1);
    expect(report.steps.accountTokens?.deleted).toBeGreaterThanOrEqual(1);
    expect(report.steps.readNotifications?.deleted).toBeGreaterThanOrEqual(1);
    expect(report.steps.resolvedIndexerFailures?.deleted).toBeGreaterThanOrEqual(1);

    const [
      remainingNonces,
      remainingKeys,
      remainingAccountTokens,
      remainingNotifications,
      remainingFailures,
    ] =
      await Promise.all([
        prisma.walletNonce.findMany({
          where: { id: { in: created.nonceIds } },
          select: { id: true },
        }),
        prisma.idempotencyKey.findMany({
          where: { id: { in: created.idempotencyIds } },
          select: { id: true },
        }),
        prisma.accountToken.findMany({
          where: { id: { in: created.accountTokenIds } },
          select: { id: true },
        }),
        prisma.notification.findMany({
          where: { id: { in: created.notificationIds } },
          select: { id: true },
        }),
        prisma.indexerFailure.findMany({
          where: { id: { in: created.failureIds } },
          select: { id: true },
        }),
      ]);

    expect(remainingNonces.map((row) => row.id)).toEqual(
      expect.arrayContaining([boundaryNonce.id, concurrentNonce.id]),
    );
    expect(remainingNonces.map((row) => row.id)).not.toContain(staleNonce.id);
    expect(remainingKeys.map((row) => row.id)).toContain(boundaryKey.id);
    expect(remainingKeys.map((row) => row.id)).not.toContain(staleKey.id);
    expect(remainingAccountTokens.map((row) => row.id)).toContain(boundaryAccountToken.id);
    expect(remainingAccountTokens.map((row) => row.id)).not.toContain(staleAccountToken.id);
    expect(remainingNotifications.map((row) => row.id)).toContain(unread.id);
    expect(remainingNotifications.map((row) => row.id)).not.toContain(oldRead.id);
    expect(remainingFailures.map((row) => row.id)).toContain(unresolvedFailure.id);
    expect(remainingFailures.map((row) => row.id)).not.toContain(resolvedFailure.id);
  });
});
