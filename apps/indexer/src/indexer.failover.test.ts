import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@wpay/database";
import { Indexer } from "./indexer";

function contractId(char: string): string {
  return `C${char.repeat(55)}`;
}

function fakePrisma() {
  const checkpoints = new Map<string, { contractId: string; lastLedger: number; cursor: string | null }>();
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
            if (!checkpoints.has(entry.contractId)) {
              checkpoints.set(entry.contractId, { ...entry });
              count += 1;
            }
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
          if (!row) return { count: 0 };
          checkpoints.set(where.contractId, { ...row, ...data });
          return { count: 1 };
        },
      ),
    },
    indexerFailure: { findMany: vi.fn(async () => []) },
  };
  return { prisma: prisma as unknown as PrismaClient, checkpoints };
}

function eventsResponse(latestLedger: number): Response {
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      result: {
        events: [],
        latestLedger,
        oldestLedger: 100,
        latestLedgerCloseTime: "0",
        oldestLedgerCloseTime: "0",
        cursor: "",
      },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function unavailable(): Response {
  return new Response("upstream unavailable", { status: 503, statusText: "Service Unavailable" });
}

describe("Indexer resilient RPC failover", () => {
  it("fails over to the secondary endpoint on transient errors and records health", async () => {
    const contract = contractId("A");
    const db = fakePrisma();
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes("rpc-1")) return unavailable();
      return eventsResponse(150);
    });
    const indexer = new Indexer(db.prisma, {
      rpcUrl: "https://rpc-1.example",
      rpcUrls: ["https://rpc-1.example", "https://rpc-2.example"],
      contracts: { paymentRouter: contract },
      startLedger: 100,
      batchSize: 10,
      logger: () => undefined,
      rpc: {
        fetch: fetchMock as unknown as typeof fetch,
        sleep: async () => undefined,
        retryJitter: () => 0.5,
        timeoutMs: 100,
        maxAttempts: 2,
        circuitFailureThreshold: 1,
        backoffBaseMs: 0,
        backoffMaxMs: 0,
      },
    });

    const results = await indexer.runOnce();
    expect(results).toEqual([
      expect.objectContaining({ contract: "paymentRouter", status: "succeeded", lastLedger: 150 }),
    ]);
    expect(db.checkpoints.get(contract)).toMatchObject({ lastLedger: 150 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0]![0])).toContain("rpc-1");
    expect(String(fetchMock.mock.calls[1]![0])).toContain("rpc-2");

    const body = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body.method).toBe("getEvents");

    expect(indexer.lastRpcEndpoint).toBe("https://rpc-2.example");
    const health = indexer.rpcHealth();
    expect(health).toMatchObject({
      status: "degraded",
      totalEndpoints: 2,
      healthyEndpoints: 1,
      openEndpoints: 1,
      lastEndpoint: "https://rpc-2.example",
    });
    expect(health!.endpoints[0]).toMatchObject({
      url: "https://rpc-1.example",
      healthy: false,
      state: "open",
      totalFailures: 1,
    });
    expect(health!.endpoints[1]).toMatchObject({
      url: "https://rpc-2.example",
      healthy: true,
      state: "closed",
      successes: 1,
    });
  });

  it("reports all endpoints down without advancing checkpoints when every attempt fails", async () => {
    const contract = contractId("B");
    const db = fakePrisma();
    const fetchMock = vi.fn(async () => unavailable());
    const indexer = new Indexer(db.prisma, {
      rpcUrl: "https://rpc-1.example",
      rpcUrls: ["https://rpc-1.example", "https://rpc-2.example"],
      contracts: { merchantRegistry: contract },
      startLedger: 100,
      batchSize: 10,
      logger: () => undefined,
      rpc: {
        fetch: fetchMock as unknown as typeof fetch,
        sleep: async () => undefined,
        retryJitter: () => 0.5,
        timeoutMs: 100,
        maxAttempts: 2,
        circuitFailureThreshold: 1,
        circuitCooldownMs: 60_000,
        backoffBaseMs: 0,
        backoffMaxMs: 0,
      },
    });

    const results = await indexer.runOnce();
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      contract: "merchantRegistry",
      status: "failed",
      lastLedger: 100,
    });
    expect(results[0]!.error).toContain("all Soroban RPC endpoints failed");
    expect(db.checkpoints.has(contract)).toBe(false);
    expect(indexer.lastRpcEndpoint).toBeNull();
    expect(indexer.rpcHealth()).toMatchObject({
      status: "down",
      totalEndpoints: 2,
      healthyEndpoints: 0,
      openEndpoints: 2,
    });
  });
});
