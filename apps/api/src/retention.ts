import { Inject, Injectable, Logger } from "@nestjs/common";
import { Prisma } from "@wpay/database";
import { APP_CONFIG, type AppConfig } from "./config";
import { PrismaService } from "./prisma.service";

type RetentionStep = {
  scanned: number;
  deleted: number;
  archived: number;
  wouldDelete: number;
  wouldArchive: number;
  remaining: number;
  limited: boolean;
  dryRun: boolean;
  error?: string;
};

type RowCleaner = {
  findIds: (take: number) => Promise<Array<{ id: string }>>;
  count: () => Promise<number>;
  deleteIds: (ids: string[]) => Promise<number>;
};

const DAY_MS = 24 * 60 * 60 * 1_000;

function retentionCutoff(now: Date, days: number): Date {
  return new Date(now.getTime() - days * DAY_MS);
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

@Injectable()
export class RetentionService {
  private readonly logger = new Logger("retention");

  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async run(now = new Date()): Promise<{
    ok: boolean;
    dryRun: boolean;
    batchSize: number;
    maxBatchesPerRun: number;
    steps: Record<string, RetentionStep>;
  }> {
    const env = this.config.env;
    const dryRun = env.RETENTION_DRY_RUN === "1";
    const steps: Record<string, RetentionStep> = {};

    await this.runStep("walletNonces", steps, () => {
      const cutoff = retentionCutoff(now, env.WALLET_NONCE_RETENTION_DAYS);
      return this.prune({
        findIds: async (take) =>
          this.prisma.walletNonce.findMany({
            where: { expiresAt: { lt: cutoff } },
            select: { id: true },
            orderBy: [{ expiresAt: "asc" }, { id: "asc" }],
            take,
          }),
        count: () => this.prisma.walletNonce.count({ where: { expiresAt: { lt: cutoff } } }),
        deleteIds: async (ids) =>
          (
            await this.prisma.walletNonce.deleteMany({
              where: { id: { in: ids }, expiresAt: { lt: cutoff } },
            })
          ).count,
      }, dryRun);
    });

    await this.runStep("idempotencyKeys", steps, () => {
      const cutoff = retentionCutoff(now, env.IDEMPOTENCY_KEY_RETENTION_DAYS);
      return this.prune({
        findIds: async (take) =>
          this.prisma.idempotencyKey.findMany({
            where: { expiresAt: { lt: cutoff } },
            select: { id: true },
            orderBy: [{ expiresAt: "asc" }, { id: "asc" }],
            take,
          }),
        count: () =>
          this.prisma.idempotencyKey.count({ where: { expiresAt: { lt: cutoff } } }),
        deleteIds: async (ids) =>
          (
            await this.prisma.idempotencyKey.deleteMany({
              where: { id: { in: ids }, expiresAt: { lt: cutoff } },
            })
          ).count,
      }, dryRun);
    });

    await this.runStep("refreshTokens", steps, () =>
      this.pruneRefreshTokenFamilies(
        retentionCutoff(now, env.REFRESH_TOKEN_RETENTION_DAYS),
        dryRun,
      ),
    );

    await this.runStep("accountTokens", steps, () => {
      const cutoff = retentionCutoff(now, env.ACCOUNT_TOKEN_RETENTION_DAYS);
      const where = {
        OR: [{ expiresAt: { lt: cutoff } }, { consumedAt: { lt: cutoff } }],
      };
      return this.prune({
        findIds: async (take) =>
          this.prisma.accountToken.findMany({
            where,
            select: { id: true },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            take,
          }),
        count: () => this.prisma.accountToken.count({ where }),
        deleteIds: async (ids) =>
          (
            await this.prisma.accountToken.deleteMany({
              where: { ...where, id: { in: ids } },
            })
          ).count,
      }, dryRun);
    });

    await this.runStep("deliveredWebhookDeliveries", steps, () => {
      const cutoff = retentionCutoff(now, env.WEBHOOK_DELIVERY_RETENTION_DAYS);
      const where = { status: "DELIVERED" as const, deliveredAt: { lt: cutoff } };
      return this.prune({
        findIds: async (take) =>
          this.prisma.webhookDelivery.findMany({
            where,
            select: { id: true },
            orderBy: [{ deliveredAt: "asc" }, { id: "asc" }],
            take,
          }),
        count: () => this.prisma.webhookDelivery.count({ where }),
        deleteIds: async (ids) =>
          (
            await this.prisma.webhookDelivery.deleteMany({
              where: { ...where, id: { in: ids } },
            })
          ).count,
      }, dryRun);
    });

    await this.runStep("failedWebhookDeliveries", steps, () => {
      const cutoff = retentionCutoff(now, env.WEBHOOK_FAILED_DELIVERY_RETENTION_DAYS);
      const where = { status: "FAILED" as const, nextAttemptAt: { lt: cutoff } };
      return this.prune({
        findIds: async (take) =>
          this.prisma.webhookDelivery.findMany({
            where,
            select: { id: true },
            orderBy: [{ nextAttemptAt: "asc" }, { id: "asc" }],
            take,
          }),
        count: () => this.prisma.webhookDelivery.count({ where }),
        deleteIds: async (ids) =>
          (
            await this.prisma.webhookDelivery.deleteMany({
              where: { ...where, id: { in: ids } },
            })
          ).count,
      }, dryRun);
    });

    await this.runStep("readNotifications", steps, () => {
      const cutoff = retentionCutoff(now, env.NOTIFICATION_READ_RETENTION_DAYS);
      const where = { readAt: { lt: cutoff } };
      return this.prune({
        findIds: async (take) =>
          this.prisma.notification.findMany({
            where,
            select: { id: true },
            orderBy: [{ readAt: "asc" }, { id: "asc" }],
            take,
          }),
        count: () => this.prisma.notification.count({ where }),
        deleteIds: async (ids) =>
          (
            await this.prisma.notification.deleteMany({
              where: { ...where, id: { in: ids } },
            })
          ).count,
      }, dryRun);
    });

    await this.runStep("resolvedIndexerFailures", steps, () => {
      const cutoff = retentionCutoff(now, env.INDEXER_FAILURE_RETENTION_DAYS);
      const where = { resolvedAt: { lt: cutoff } };
      return this.prune({
        findIds: async (take) =>
          this.prisma.indexerFailure.findMany({
            where,
            select: { id: true },
            orderBy: [{ resolvedAt: "asc" }, { id: "asc" }],
            take,
          }),
        count: () => this.prisma.indexerFailure.count({ where }),
        deleteIds: async (ids) =>
          (
            await this.prisma.indexerFailure.deleteMany({
              where: { ...where, id: { in: ids } },
            })
          ).count,
      }, dryRun);
    });

    await this.runStep("indexedEvents", steps, () =>
      this.archiveIndexedEvents(
        retentionCutoff(now, env.INDEXED_EVENT_ARCHIVE_AFTER_DAYS),
        dryRun,
      ),
    );

    const ok = Object.values(steps).every((step) => !step.error);
    this.logger.log(
      JSON.stringify({
        dryRun,
        batchSize: env.RETENTION_BATCH_SIZE,
        maxBatchesPerRun: env.RETENTION_MAX_BATCHES_PER_RUN,
        steps,
      }),
    );
    return {
      ok,
      dryRun,
      batchSize: env.RETENTION_BATCH_SIZE,
      maxBatchesPerRun: env.RETENTION_MAX_BATCHES_PER_RUN,
      steps,
    };
  }

  private async runStep(
    name: string,
    steps: Record<string, RetentionStep>,
    operation: () => Promise<RetentionStep>,
  ): Promise<void> {
    try {
      steps[name] = await operation();
    } catch (error) {
      const message = describeError(error);
      steps[name] = {
        scanned: 0,
        deleted: 0,
        archived: 0,
        wouldDelete: 0,
        wouldArchive: 0,
        remaining: 0,
        limited: false,
        dryRun: this.config.env.RETENTION_DRY_RUN === "1",
        error: message,
      };
      this.logger.warn(`${name} cleanup failed: ${message}`);
    }
  }

  private async prune(cleaner: RowCleaner, dryRun: boolean): Promise<RetentionStep> {
    const { RETENTION_BATCH_SIZE: batchSize, RETENTION_MAX_BATCHES_PER_RUN: maxBatches } =
      this.config.env;
    if (dryRun) {
      const count = await cleaner.count();
      return {
        scanned: count,
        deleted: 0,
        archived: 0,
        wouldDelete: count,
        wouldArchive: 0,
        remaining: count,
        limited: count > batchSize * maxBatches,
        dryRun,
      };
    }

    let scanned = 0;
    let deleted = 0;
    let batches = 0;
    while (batches < maxBatches) {
      const rows = await cleaner.findIds(batchSize);
      if (rows.length === 0) break;
      scanned += rows.length;
      deleted += await cleaner.deleteIds(rows.map((row) => row.id));
      batches += 1;
      if (rows.length < batchSize) break;
    }
    const remaining = await cleaner.count();
    return {
      scanned,
      deleted,
      archived: 0,
      wouldDelete: 0,
      wouldArchive: 0,
      remaining,
      limited: batches === maxBatches && remaining > 0,
      dryRun,
    };
  }

  private async pruneRefreshTokenFamilies(
    cutoff: Date,
    dryRun: boolean,
  ): Promise<RetentionStep> {
    const { RETENTION_BATCH_SIZE: batchSize, RETENTION_MAX_BATCHES_PER_RUN: maxBatches } =
      this.config.env;
    let scanned = 0;
    let deleted = 0;
    let batches = 0;
    let cursor: string | undefined;

    while (batches < maxBatches) {
      const families = await this.prisma.refreshToken.findMany({
        where: {
          expiresAt: { lt: cutoff },
          ...(cursor ? { familyId: { gt: cursor } } : {}),
        },
        distinct: ["familyId"],
        select: { familyId: true },
        orderBy: { familyId: "asc" },
        take: batchSize,
      });
      if (families.length === 0) break;
      scanned += families.length;
      for (const { familyId } of families) {
        const stillValid = await this.prisma.refreshToken.count({
          where: { familyId, expiresAt: { gte: cutoff } },
        });
        if (stillValid > 0) continue;
        const staleWhere = { familyId, expiresAt: { lt: cutoff } };
        if (dryRun) {
          deleted += await this.prisma.refreshToken.count({ where: staleWhere });
        } else {
          deleted += (
            await this.prisma.refreshToken.deleteMany({ where: staleWhere })
          ).count;
        }
      }
      cursor = families[families.length - 1]!.familyId;
      batches += 1;
      if (families.length < batchSize) break;
    }

    const remaining = await this.prisma.refreshToken.count({
      where: { expiresAt: { lt: cutoff } },
    });
    return {
      scanned,
      deleted: dryRun ? 0 : deleted,
      archived: 0,
      wouldDelete: dryRun ? deleted : 0,
      wouldArchive: 0,
      remaining,
      limited: batches === maxBatches && remaining > 0,
      dryRun,
    };
  }

  private async archiveIndexedEvents(cutoff: Date, dryRun: boolean): Promise<RetentionStep> {
    const { RETENTION_BATCH_SIZE: batchSize, RETENTION_MAX_BATCHES_PER_RUN: maxBatches } =
      this.config.env;
    const where = { processedAt: { lt: cutoff } };
    const candidates = await this.prisma.indexedEvent.count({ where });
    if (dryRun) {
      return {
        scanned: candidates,
        deleted: 0,
        archived: 0,
        wouldDelete: 0,
        wouldArchive: candidates,
        remaining: candidates,
        limited: candidates > batchSize * maxBatches,
        dryRun,
      };
    }

    let scanned = 0;
    let archived = 0;
    let batches = 0;
    while (batches < maxBatches) {
      const rows = await this.prisma.indexedEvent.findMany({
        where,
        orderBy: [{ processedAt: "asc" }, { id: "asc" }],
        take: batchSize,
      });
      if (rows.length === 0) break;
      scanned += rows.length;
      for (const row of rows) {
        const eventLockKey = `${row.txHash}:${row.eventIndex}`;
        archived += await this.prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${row.contractId}), hashtext(${eventLockKey}))`;
          const current = await tx.indexedEvent.findUnique({ where: { id: row.id } });
          if (!current || current.processedAt >= cutoff) return 0;
          await tx.indexedEventArchive.createMany({
            data: [
              {
                ...current,
                payload: current.payload as Prisma.InputJsonValue,
                archivedAt: new Date(),
              },
            ],
            skipDuplicates: true,
          });
          return (
            await tx.indexedEvent.deleteMany({
              where: { id: current.id, processedAt: { lt: cutoff } },
            })
          ).count;
        });
      }
      batches += 1;
      if (rows.length < batchSize) break;
    }
    const remaining = await this.prisma.indexedEvent.count({ where });
    return {
      scanned,
      deleted: 0,
      archived,
      wouldDelete: 0,
      wouldArchive: 0,
      remaining,
      limited: batches === maxBatches && remaining > 0,
      dryRun,
    };
  }
}
