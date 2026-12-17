import { createServer } from "node:http";
import { networkConfig, parseServerEnv } from "@wpay/config";
import { prisma } from "@wpay/database";
import {
  buildHealthSnapshot,
  renderMetrics,
  updateContractStates,
  type ContractRunState,
} from "./health";
import { Indexer } from "./indexer";
import { LeaderLock } from "./leader";
import { buildIndexerOptions } from "./runtime-config";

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
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const held = await lock.acquire().catch((error) => {
        leader = false;
        throw error;
      });
      if (held !== leader) {
        console.log(`[indexer] ${held ? "acquired leadership" : "following another leader"}`);
      }
      leader = held;
      if (!leader) {
        lastError = null;
        return;
      }
      const results = await indexer.runOnce();
      const now = new Date();
      contractStates = updateContractStates(contractStates, results, now);
      const failedResults = results.filter((result) => result.status === "failed");
      const skippedResults = results.filter((result) => result.status === "skipped");
      const inserted = results.reduce((sum, result) => sum + result.inserted, 0);
      const applied = results.reduce((sum, result) => sum + result.applied, 0);
      const failed = results.reduce((sum, result) => sum + result.failed, 0);
      if (inserted > 0 || applied > 0 || failed > 0) {
        console.log(`[indexer] inserted=${inserted} applied=${applied} failed=${failed}`);
      }
      if (failedResults.length > 0) {
        lastError = `${failedResults.length} contract(s) failed: ${failedResults
          .map((result) => result.contract)
          .join(", ")}`;
        console.error(`[indexer] ${lastError}`);
      } else {
        lastError = null;
      }
      if (skippedResults.length > 0) {
        console.warn(
          `[indexer] skipped contracts without an id: ${skippedResults
            .map((result) => result.contract)
            .join(", ")}`,
        );
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      console.error(`[indexer] run failed: ${lastError}`);
    } finally {
      lastRun = new Date();
      running = false;
    }
  };

  // Initial pass, then a fixed interval. `unref` on shutdown handles SIGTERM.
  await tick();
  const timer = setInterval(() => void tick(), intervalMs);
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
