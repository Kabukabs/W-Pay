import { createServer, type RequestListener, type Server } from "node:http";
import type { ContractName } from "@wpay/config";
import { afterEach, describe, expect, it } from "vitest";
import type { IngestResult } from "./indexer";
import { createIndexerRuntime } from "./server";

function okResult(contract: ContractName = "paymentRouter"): IngestResult {
  return {
    contract,
    contractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
    status: "succeeded",
    fetched: 1,
    inserted: 1,
    skipped: 0,
    applied: 1,
    failed: 0,
    lastLedger: 120,
  };
}

async function startTestServer(handler: RequestListener): Promise<{
  server: Server;
  baseUrl: string;
}> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("expected TCP address");
  }
  return { server, baseUrl: `http://127.0.0.1:${address.port}` };
}

describe("indexer HTTP health, metrics, and tick failure handling", () => {
  const servers: Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const server = servers.pop()!;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("returns 200 ok on /health and exposes success metrics after a healthy tick", async () => {
    let clockMs = Date.parse("2026-12-18T00:00:00.000Z");
    const runtime = createIndexerRuntime({
      prisma: { indexerFailure: { count: async () => 0 } },
      indexer: { runOnce: async () => [okResult()] },
      lock: { acquire: async () => true },
      now: () => new Date(clockMs),
    });

    await runtime.tick();
    const { server, baseUrl } = await startTestServer((req, res) => void runtime.handler(req, res));
    servers.push(server);

    const healthRes = await fetch(`${baseUrl}/health`);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as Record<string, unknown>;
    expect(health.status).toBe("ok");
    expect(health.databaseUp).toBe(true);
    expect(health.lastRunError).toBeNull();
    expect(health.lastDatabaseError).toBeNull();
    expect(health.lastSuccessAt).toBe("2026-12-18T00:00:00.000Z");

    const metricsRes = await fetch(`${baseUrl}/metrics`);
    expect(metricsRes.status).toBe(200);
    const metrics = await metricsRes.text();
    const expectedTs = Math.floor(clockMs / 1000);
    expect(metrics).toContain(`wpay_indexer_last_success_timestamp_seconds ${expectedTs}`);
    expect(metrics).toContain(`wpay_indexer_last_attempt_timestamp_seconds ${expectedTs}`);
    expect(metrics).toContain("wpay_indexer_last_run_ok 1");
    expect(metrics).toContain("wpay_indexer_database_up 1");
    expect(metrics).toContain("wpay_indexer_run_failures_total 0");
  });

  it("returns 503 degraded on /health when unresolved failures exist", async () => {
    const runtime = createIndexerRuntime({
      prisma: { indexerFailure: { count: async () => 3 } },
      indexer: { runOnce: async () => [okResult()] },
      lock: { acquire: async () => true },
    });

    await runtime.tick();
    const { server, baseUrl } = await startTestServer((req, res) => void runtime.handler(req, res));
    servers.push(server);

    const healthRes = await fetch(`${baseUrl}/health`);
    expect(healthRes.status).toBe(503);
    const health = (await healthRes.json()) as Record<string, unknown>;
    expect(health.status).toBe("degraded");
    expect(health.unresolvedFailures).toBe(3);
  });

  it("does not advance success timestamp on failed tick and preserves run error across DB errors", async () => {
    let clockMs = Date.parse("2026-12-18T00:00:00.000Z");
    let shouldFailRun = false;
    let shouldFailDb = false;

    const runtime = createIndexerRuntime({
      prisma: {
        indexerFailure: {
          count: async () => {
            if (shouldFailDb) throw new Error("postgres connection refused");
            return 0;
          },
        },
      },
      indexer: {
        runOnce: async () => {
          if (shouldFailRun) throw new Error("soroban rpc timeout");
          return [okResult()];
        },
      },
      lock: { acquire: async () => true },
      now: () => new Date(clockMs),
    });

    await runtime.tick();
    const firstSuccessTs = Math.floor(clockMs / 1000);

    // Advance time and fail the next tick.
    clockMs += 600_000;
    shouldFailRun = true;
    await runtime.tick();
    const failedAttemptTs = Math.floor(clockMs / 1000);

    const { server, baseUrl } = await startTestServer((req, res) => void runtime.handler(req, res));
    servers.push(server);

    const degradedRes = await fetch(`${baseUrl}/health`);
    expect(degradedRes.status).toBe(503);
    const degraded = (await degradedRes.json()) as Record<string, unknown>;
    expect(degraded.status).toBe("degraded");
    expect(degraded.lastRunError).toBe("soroban rpc timeout");
    expect(degraded.lastSuccessAt).toBe("2026-12-18T00:00:00.000Z");
    expect(degraded.lastAttemptAt).toBe("2026-12-18T00:10:00.000Z");

    // Now fail the DB count query as well: lastRunError must NOT be overwritten.
    shouldFailDb = true;
    const dbFailHealthRes = await fetch(`${baseUrl}/health`);
    expect(dbFailHealthRes.status).toBe(503);
    const dbFailHealth = (await dbFailHealthRes.json()) as Record<string, unknown>;
    expect(dbFailHealth.status).toBe("degraded");
    expect(dbFailHealth.databaseUp).toBe(false);
    expect(dbFailHealth.lastRunError).toBe("soroban rpc timeout");
    expect(dbFailHealth.lastDatabaseError).toBe("postgres connection refused");

    // /metrics must stay 200 and parseable, exposing DB failure + unchanged success timestamp.
    const metricsRes = await fetch(`${baseUrl}/metrics`);
    expect(metricsRes.status).toBe(200);
    const metrics = await metricsRes.text();
    expect(metrics).toContain(`wpay_indexer_last_success_timestamp_seconds ${firstSuccessTs}`);
    expect(metrics).toContain(`wpay_indexer_last_run_timestamp_seconds ${firstSuccessTs}`);
    expect(metrics).toContain(`wpay_indexer_last_attempt_timestamp_seconds ${failedAttemptTs}`);
    expect(metrics).toContain("wpay_indexer_last_run_ok 0");
    expect(metrics).toContain("wpay_indexer_database_up 0");
    expect(metrics).toContain("wpay_indexer_run_failures_total 1");
    expect(metrics).toContain("wpay_indexer_metrics_errors_total 1");
  });
});
