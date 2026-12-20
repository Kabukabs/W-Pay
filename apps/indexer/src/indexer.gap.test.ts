import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@wpay/database";
import { Indexer } from "./indexer";

const CONTRACT_ID = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";

describe("Indexer retention-clamped history gaps (#123)", () => {
  it("records a durable IndexerGap on retention clamp, marks consistency unhealthy, and recovers when resolved", async () => {
    const gaps = new Map<
      string,
      {
        id: string;
        contractId: string;
        requestedStartLedger: number;
        retainedOldestLedger: number;
        retainedLatestLedger: number;
        reason: string;
        detectedAt: Date;
        resolvedAt: Date | null;
        resolvedBy: string | null;
        resolutionNote: string | null;
      }
    >();

    const checkpoint = {
      id: "cp_1",
      contractId: CONTRACT_ID,
      lastLedger: 1,
      cursor: null as string | null,
      updatedAt: new Date(),
    };

    const prisma = {
      indexerCheckpoint: {
        findUnique: vi.fn().mockImplementation(async () => checkpoint),
        findMany: vi.fn().mockImplementation(async () => [checkpoint]),
        upsert: vi.fn(async ({ update }: { update: { lastLedger: number; cursor: string | null } }) => {
          checkpoint.lastLedger = update.lastLedger;
          checkpoint.cursor = update.cursor;
          checkpoint.updatedAt = new Date();
          return checkpoint;
        }),
        updateMany: vi.fn(async ({ data }: { data: { lastLedger: number; cursor: string | null } }) => {
          checkpoint.lastLedger = data.lastLedger;
          checkpoint.cursor = data.cursor;
          checkpoint.updatedAt = new Date();
          return { count: 1 };
        }),
      },
      indexerGap: {
        upsert: vi.fn(
          async ({
            where,
            create,
            update,
          }: {
            where: {
              contractId_requestedStartLedger_retainedOldestLedger: {
                contractId: string;
                requestedStartLedger: number;
                retainedOldestLedger: number;
              };
            };
            create: {
              contractId: string;
              requestedStartLedger: number;
              retainedOldestLedger: number;
              retainedLatestLedger: number;
              reason: string;
            };
            update: { retainedLatestLedger: number };
          }) => {
            const key = `${where.contractId_requestedStartLedger_retainedOldestLedger.contractId}:${where.contractId_requestedStartLedger_retainedOldestLedger.requestedStartLedger}:${where.contractId_requestedStartLedger_retainedOldestLedger.retainedOldestLedger}`;
            const existing = gaps.get(key);
            if (existing) {
              existing.retainedLatestLedger = update.retainedLatestLedger;
              return existing;
            }
            const created = {
              id: `gap_${gaps.size + 1}`,
              ...create,
              detectedAt: new Date(),
              resolvedAt: null,
              resolvedBy: null,
              resolutionNote: null,
            };
            gaps.set(key, created);
            return created;
          },
        ),
        findMany: vi.fn(async () => [...gaps.values()].filter((g) => g.resolvedAt === null)),
        update: vi.fn(
          async ({
            where,
            data,
          }: {
            where: { id: string };
            data: { resolvedAt: Date; resolvedBy: string; resolutionNote: string | null };
          }) => {
            const entry = [...gaps.values()].find((g) => g.id === where.id)!;
            entry.resolvedAt = data.resolvedAt;
            entry.resolvedBy = data.resolvedBy;
            entry.resolutionNote = data.resolutionNote;
            return entry;
          },
        ),
      },
      indexedEvent: {
        groupBy: vi.fn().mockResolvedValue([]),
        aggregate: vi.fn().mockResolvedValue({
          _count: { _all: 0 },
          _min: { ledger: null },
          _max: { ledger: null },
        }),
      },
      indexedEventArchive: {
        groupBy: vi.fn().mockResolvedValue([]),
        aggregate: vi.fn().mockResolvedValue({
          _count: { _all: 0 },
          _min: { ledger: null },
          _max: { ledger: null },
        }),
      },
      indexerFailure: {
        findMany: vi.fn().mockResolvedValue([]),
        aggregate: vi.fn().mockResolvedValue({ _max: { attempts: 0 } }),
      },
      payment: {
        count: vi.fn().mockResolvedValue(0),
        findMany: vi.fn().mockResolvedValue([]),
      },
      invoice: { count: vi.fn().mockResolvedValue(0) },
      settlementWindow: { count: vi.fn().mockResolvedValue(0) },
    } as unknown as PrismaClient;

    const getEvents = vi
      .fn()
      .mockRejectedValueOnce(new Error("startLedger must be within the ledger range: 500 - 1000"))
      .mockResolvedValueOnce({ events: [], latestLedger: 1000, cursor: "" });

    const indexer = new Indexer(prisma, {
      rpcUrl: "https://soroban-testnet.stellar.org",
      contracts: { paymentRouter: CONTRACT_ID },
      startLedger: 1,
      batchSize: 50,
    });
    (indexer as unknown as { server: { getEvents: typeof getEvents } }).server = { getEvents };

    const result = await indexer.ingestContract("paymentRouter", CONTRACT_ID);
    expect(result.status).toBe("succeeded");
    expect(result.lastLedger).toBe(1000);
    expect(gaps.size).toBe(1);

    const stored = [...gaps.values()][0]!;
    expect(stored.requestedStartLedger).toBe(1);
    expect(stored.retainedOldestLedger).toBe(500);
    expect(stored.retainedLatestLedger).toBe(1000);

    // Consistency must be unhealthy while gap is unresolved even though checkpoint advanced.
    const reportBefore = await indexer.consistency();
    expect(reportBefore.ok).toBe(false);
    expect(reportBefore.gaps.unresolved).toBe(1);

    // Resolving the gap restores consistency.
    await indexer.resolveGap(stored.id, "GADMIN", "Backfilled offline");
    const reportAfter = await indexer.consistency();
    expect(reportAfter.ok).toBe(true);
    expect(reportAfter.gaps.unresolved).toBe(0);
  });
});
