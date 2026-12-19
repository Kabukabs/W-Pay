import { describe, expect, it, vi } from "vitest";
import { nativeToScVal } from "@stellar/stellar-sdk";
import { Prisma, type PrismaClient } from "@wpay/database";
import { Indexer, safeErrorMessage } from "./indexer";

interface CheckpointRow {
  contractId: string;
  lastLedger: number;
  cursor: string | null;
  updatedAt: Date;
}

/**
 * Minimal in-memory Prisma double covering the calls used by ingestContract.
 * The unknown event shape keeps applyProjection out of the path, so only the
 * event, failure and checkpoint tables are needed.
 */
function fakePrisma(options: { failTransactionFor?: (contractId: string) => unknown } = {}) {
  const checkpoints = new Map<string, CheckpointRow>();
  const events: Record<string, unknown>[] = [];
  const archivedEvents = new Map<string, { id: string }>();
  const failures: Record<string, unknown>[] = [];
  let failureId = 0;

  const prisma = {
    indexerCheckpoint: {
      findUnique: vi.fn(async ({ where }: { where: { contractId: string } }) => {
        const row = checkpoints.get(where.contractId);
        return row ? { ...row } : null;
      }),
      createMany: vi.fn(
        async ({ data }: { data: { contractId: string; lastLedger: number; cursor: string | null }[] }) => {
          let count = 0;
          for (const entry of data) {
            if (checkpoints.has(entry.contractId)) continue;
            checkpoints.set(entry.contractId, { ...entry, updatedAt: new Date() });
            count += 1;
          }
          return { count };
        },
      ),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { contractId: string; lastLedger: number; cursor: string | null };
          data: { lastLedger: number; cursor: string | null };
        }) => {
          const row = checkpoints.get(where.contractId);
          if (
            !row ||
            row.lastLedger !== where.lastLedger ||
            row.cursor !== where.cursor
          ) {
            return { count: 0 };
          }
          checkpoints.set(where.contractId, { ...row, ...data, updatedAt: new Date() });
          return { count: 1 };
        },
      ),
    },
    indexedEvent: { events },
    indexerFailure: {
      findMany: vi.fn(async () => []),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        failureId += 1;
        const row = {
          id: `failure-${failureId}`,
          attempts: 0,
          resolvedAt: null,
          createdAt: new Date(),
          ...data,
        };
        failures.push(row);
        return row;
      }),
      update: vi.fn(async () => ({})),
      updateMany: vi.fn(
        async ({
          where,
        }: {
          where: { contractId: string; eventIndex: string; resolvedAt: null };
        }) => {
          let count = 0;
          for (const row of failures) {
            if (
              row.contractId === where.contractId &&
              row.eventIndex === where.eventIndex &&
              row.resolvedAt === null
            ) {
              row.resolvedAt = new Date();
              count += 1;
            }
          }
          return { count };
        },
      ),
    },
    $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => {
      const tx = {
        $executeRaw: vi.fn(async () => 0),
        indexedEventArchive: {
          findUnique: vi.fn(
            async ({
              where,
            }: {
              where: {
                contractId_txHash_eventIndex: {
                  contractId: string;
                  txHash: string;
                  eventIndex: string;
                };
              };
            }) => {
              const { contractId, txHash, eventIndex } = where.contractId_txHash_eventIndex;
              return archivedEvents.get(`${contractId}:${txHash}:${eventIndex}`) ?? null;
            },
          ),
        },
        indexedEvent: {
          create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
            const forced = options.failTransactionFor?.(String(data.contractId));
            if (forced) throw forced;
            events.push(data);
            return data;
          }),
        },
        indexerFailure: {
          create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
            failureId += 1;
            const row = {
              id: `failure-${failureId}`,
              attempts: 0,
              resolvedAt: null,
              createdAt: new Date(),
              ...data,
            };
            failures.push(row);
            return row;
          }),
        },
      };
      return callback(tx);
    }),
  };

  return {
    prisma: prisma as unknown as PrismaClient,
    checkpoints,
    events,
    archivedEvents,
    failures,
  };
}

function unknownEvent(ledger: number, seed: string) {
  return {
    id: `event-${seed}`,
    ledger,
    txHash: seed.repeat(64).slice(0, 64),
    topic: [],
    value: nativeToScVal(1n),
  };
}

function contractId(char: string): string {
  return `C${char.repeat(55)}`;
}

function domainUniqueConflict(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
    code: "P2002",
    clientVersion: "test",
    meta: { target: ["txHash"] },
  });
}

describe("Indexer.runOnce contract isolation", () => {
  it("skips archived event identities during historical replay", async () => {
    const contract = contractId("C");
    const db = fakePrisma();
    const event = unknownEvent(120, "c");
    db.archivedEvents.set(`${contract}:${event.txHash}:${event.id}`, { id: "archive_1" });
    const getEvents = vi.fn(async () => ({
      events: [event],
      cursor: "archived-cursor",
      latestLedger: 121,
    }));
    const indexer = new Indexer(db.prisma, {
      rpcUrl: "http://127.0.0.1:1",
      contracts: { paymentRouter: contract },
      startLedger: 100,
      batchSize: 10,
      logger: () => undefined,
    });
    Object.assign(indexer as unknown as { server: unknown }, { server: { getEvents } });

    const replay = await indexer.ingestContract("paymentRouter", contract);

    expect(replay).toMatchObject({ inserted: 0, skipped: 1, failed: 0, lastLedger: 121 });
    expect(db.events).toHaveLength(0);
    expect(db.failures).toHaveLength(0);
    expect(db.checkpoints.get(contract)).toMatchObject({ lastLedger: 121 });
  });

  it("continues other contracts when one contract's RPC call fails and retries it next pass", async () => {
    const good = contractId("B");
    const bad = contractId("A");
    const db = fakePrisma();
    const logs: string[] = [];
    let badCalls = 0;
    const getEvents = vi.fn(
      async (request: {
        filters: { contractIds: string[] }[];
        startLedger?: number;
        cursor?: string;
      }) => {
        const target = request.filters[0]!.contractIds[0]!;
        if (target === bad) {
          badCalls += 1;
          if (badCalls === 1) throw new Error("RPC timeout");
          return { events: [], cursor: "cursor-bad", latestLedger: 160 };
        }
        if (target === good) {
          if (request.cursor === "cursor-good") {
            return { events: [], cursor: "cursor-good-2", latestLedger: 151 };
          }
          return {
            events: [unknownEvent(140, "b")],
            cursor: "cursor-good",
            latestLedger: 150,
          };
        }
        return { events: [], cursor: charCursor(target), latestLedger: 150 };
      },
    );
    const indexer = new Indexer(db.prisma, {
      rpcUrl: "http://127.0.0.1:1",
      contracts: { paymentRouter: bad, merchantRegistry: good },
      startLedger: 100,
      batchSize: 10,
      logger: (message) => logs.push(message),
    });
    Object.assign(indexer as unknown as { server: unknown }, { server: { getEvents } });

    const first = await indexer.runOnce();

    expect(first).toHaveLength(2);
    expect(first[0]).toMatchObject({
      contract: "paymentRouter",
      contractId: bad,
      status: "failed",
      fetched: 0,
      inserted: 0,
      lastLedger: 100,
      error: "RPC timeout",
    });
    expect(first[1]).toMatchObject({
      contract: "merchantRegistry",
      contractId: good,
      status: "succeeded",
      fetched: 1,
      inserted: 1,
      failed: 1,
      lastLedger: 150,
    });
    expect(db.checkpoints.has(bad)).toBe(false);
    expect(db.checkpoints.get(good)).toMatchObject({ lastLedger: 150, cursor: "cursor-good" });
    expect(db.events).toHaveLength(1);
    expect(logs.some((line) => line.includes("paymentRouter") && line.includes("continuing"))).toBe(
      true,
    );

    // The next tick retries the failed contract from its unchanged checkpoint
    // and also advances the healthy contract normally.
    const second = await indexer.runOnce();

    const badRequests = getEvents.mock.calls
      .map(([request]) => request)
      .filter((request) => request.filters[0]!.contractIds[0] === bad);
    expect(badRequests).toHaveLength(2);
    expect(badRequests[1]).toMatchObject({ startLedger: 100 });
    expect(badRequests[1]).not.toHaveProperty("cursor");
    expect(second[0]).toMatchObject({
      contract: "paymentRouter",
      status: "succeeded",
      lastLedger: 160,
    });
    expect(db.checkpoints.get(bad)).toMatchObject({ lastLedger: 160, cursor: "cursor-bad" });
    expect(db.checkpoints.get(good)).toBeDefined();
  });

  it("isolates a domain unique conflict instead of aborting the pass", async () => {
    const bad = contractId("A");
    const good = contractId("B");
    const db = fakePrisma({
      failTransactionFor: (id) => (id === bad ? domainUniqueConflict() : null),
    });
    const getEvents = vi.fn(async (request: { filters: { contractIds: string[] }[] }) => {
      const target = request.filters[0]!.contractIds[0]!;
      if (target === bad) {
        return { events: [unknownEvent(120, "a")], cursor: "cursor-a", latestLedger: 125 };
      }
      return { events: [unknownEvent(121, "b")], cursor: "cursor-b", latestLedger: 126 };
    });
    const indexer = new Indexer(db.prisma, {
      rpcUrl: "http://127.0.0.1:1",
      contracts: { paymentRouter: bad, merchantRegistry: good },
      startLedger: 100,
      batchSize: 10,
      logger: () => undefined,
    });
    Object.assign(indexer as unknown as { server: unknown }, { server: { getEvents } });

    const results = await indexer.runOnce();

    expect(results[0]).toMatchObject({
      contract: "paymentRouter",
      status: "failed",
      lastLedger: 100,
    });
    expect(results[0]!.error).toContain("Unique constraint failed");
    expect(db.checkpoints.has(bad)).toBe(false);
    expect(results[1]).toMatchObject({
      contract: "merchantRegistry",
      status: "succeeded",
      inserted: 1,
      lastLedger: 126,
    });
    expect(db.checkpoints.get(good)).toMatchObject({ lastLedger: 126, cursor: "cursor-b" });
    expect(db.events).toHaveLength(1);
    expect(db.events[0]).toMatchObject({ contractId: good });
  });

  it("reports skipped entries for configured contracts with no id", async () => {
    const good = contractId("B");
    const db = fakePrisma();
    const getEvents = vi.fn(async () => ({
      events: [unknownEvent(130, "b")],
      cursor: "cursor-good",
      latestLedger: 150,
    }));
    const indexer = new Indexer(db.prisma, {
      rpcUrl: "http://127.0.0.1:1",
      contracts: { paymentRouter: undefined, merchantRegistry: good },
      startLedger: 100,
      batchSize: 10,
      logger: () => undefined,
    });
    Object.assign(indexer as unknown as { server: unknown }, { server: { getEvents } });

    const results = await indexer.runOnce();

    expect(results[0]).toMatchObject({
      contract: "paymentRouter",
      contractId: "",
      status: "skipped",
      inserted: 0,
      lastLedger: 0,
    });
    expect(results[1]).toMatchObject({ contract: "merchantRegistry", status: "succeeded" });
    expect(getEvents).toHaveBeenCalledTimes(1);
  });
});

describe("safeErrorMessage", () => {
  it("truncates long errors and strips URL credentials", () => {
    const long = `request https://user:secret@rpc.example.com/events failed: ${"x".repeat(400)}`;
    const message = safeErrorMessage(long, 80);
    expect(message.length).toBeLessThanOrEqual(80);
    expect(message).not.toContain("user:secret");
    expect(message).toContain("https://***@rpc.example.com");
  });

  it("handles empty and non-error values", () => {
    expect(safeErrorMessage("")).toBe("unknown error");
    expect(safeErrorMessage(42)).toBe("42");
  });
});

function charCursor(value: string): string {
  return `cursor-${value}`;
}
