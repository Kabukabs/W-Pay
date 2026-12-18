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
  const runtime = createIndexerRuntime({ prisma, indexer, lock });

  const port = Number(process.env.INDEXER_PORT ?? 4100);
  createServer((request, response) => void runtime.handler(request, response)).listen(port, () =>
    console.log(`[indexer] health endpoint on :${port}/health`),
  );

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
