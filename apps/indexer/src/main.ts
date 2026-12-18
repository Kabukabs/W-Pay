import { createServer } from "node:http";
import { networkConfig, parseServerEnv } from "@wpay/config";
import { prisma } from "@wpay/database";
import { Indexer } from "./indexer";
import { LeaderLock } from "./leader";
import { buildIndexerOptions } from "./runtime-config";
import { createIndexerRuntime } from "./server";

/**
 * Long-running indexer with a tiny health endpoint.
 *
 * It polls Soroban RPC for events from every configured contract. The interval
 * is deliberately conservative; the checkpoint means a missed tick simply
 * catches up on the next one.
 */
async function main(): Promise<void> {
  const { env, contracts } = parseServerEnv(process.env);
  if (Object.keys(contracts).length === 0) {
    console.warn(
      "[indexer] no CONTRACT_*_ID variables are set; the indexer will idle until contracts are configured",
    );
  }
  const network = networkConfig(env.STELLAR_NETWORK);
  const indexer = new Indexer(prisma, buildIndexerOptions(env, contracts, network));
  const lock = new LeaderLock(process.env.DATABASE_URL ?? "");
  let leader = false;
  let lastRun = new Date();
  let lastError: string | null = null;
  let lastFailures = 0;
  let lastGaps = 0;
  let contractStates: Record<string, ContractRunState> = {};
  const port = Number(process.env.INDEXER_PORT ?? 4100);
  createServer(async (request, response) => {
    if (request.url === "/health") {
      try {
        [lastFailures, lastGaps] = await Promise.all([
          prisma.indexerFailure.count({ where: { resolvedAt: null } }),
          prisma.indexerGap.count({ where: { resolvedAt: null } }),
        ]);
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
      }
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify(
          buildHealthSnapshot({
            leader,
            lastRun,
            lastError,
            unresolvedFailures: lastFailures,
            unresolvedGaps: lastGaps,
            contractStates,
          }),
        ),
      );
      return;
    }
    if (request.url === "/metrics") {
      try {
        [lastFailures, lastGaps] = await Promise.all([
          prisma.indexerFailure.count({ where: { resolvedAt: null } }),
          prisma.indexerGap.count({ where: { resolvedAt: null } }),
        ]);
      } catch {
        // A metrics scrape must not fail because Postgres is briefly unavailable.
      }
      response.setHeader("content-type", "text/plain; version=0.0.4");
      response.end(
        renderMetrics({
          leader,
          lastRun,
          lastError,
          unresolvedFailures: lastFailures,
          unresolvedGaps: lastGaps,
          contractStates,
        }),
      );
      return;
    }
    response.statusCode = 404;
    response.end("not found");
  }).listen(port, () => console.log(`[indexer] health endpoint on :${port}/health`));

  const intervalMs = Number(process.env.INDEXER_INTERVAL_MS ?? 5_000);
  // Initial pass, then a fixed interval. `unref` on shutdown handles SIGTERM.
  await runtime.tick();
  const timer = setInterval(() => void runtime.tick(), intervalMs);
  const shutdown = async () => {
    clearInterval(timer);
    await lock.release();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

void main();
