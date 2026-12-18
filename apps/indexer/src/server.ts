import type { IncomingMessage, ServerResponse } from "node:http";
import {
  buildHealthSnapshot,
  renderMetrics,
  updateContractStates,
  type ContractRunState,
} from "./health";
import type { RpcHealthReport } from "@wpay/sdk";
import type { IngestResult } from "./indexer";

export interface IndexerFailureCounter {
  indexerFailure: {
    count: (args: { where: { resolvedAt: null } }) => Promise<number>;
  };
}

export interface IndexerRunner {
  runOnce: () => Promise<IngestResult[]>;
  rpcHealth?: () => RpcHealthReport | null;
}

export interface IndexerLock {
  acquire: () => Promise<boolean>;
}

export interface IndexerRuntimeDeps {
  prisma: IndexerFailureCounter;
  indexer: IndexerRunner;
  lock: IndexerLock;
  now?: () => Date;
}

export function createIndexerRuntime(deps: IndexerRuntimeDeps) {
  const clock = deps.now ?? (() => new Date());
  let leader = false;
  let lastAttemptAt = clock();
  let lastSuccessAt: Date | null = null;
  let lastRunError: string | null = null;
  let lastDatabaseError: string | null = null;
  let databaseUp = true;
  let lastFailures = 0;
  let runFailuresTotal = 0;
  let metricsErrorsTotal = 0;
  let contractStates: Record<string, ContractRunState> = {};
  let running = false;

  const refreshFailureCount = async (countAsMetricsError: boolean) => {
    try {
      lastFailures = await deps.prisma.indexerFailure.count({ where: { resolvedAt: null } });
      databaseUp = true;
      lastDatabaseError = null;
    } catch (error) {
      databaseUp = false;
      lastDatabaseError = error instanceof Error ? error.message : String(error);
      if (countAsMetricsError) {
        metricsErrorsTotal += 1;
      }
    }
  };

  const snapshotInput = () => ({
    leader,
    lastRun: lastAttemptAt,
    lastAttemptAt,
    lastSuccessAt,
    lastError: lastRunError ?? lastDatabaseError,
    lastRunError,
    lastDatabaseError,
    databaseUp,
    runFailuresTotal,
    metricsErrorsTotal,
    unresolvedFailures: lastFailures,
    rpc: deps.indexer.rpcHealth?.() ?? null,
    contractStates,
  });

  const handler = async (request: IncomingMessage, response: ServerResponse) => {
    if (request.url === "/health") {
      await refreshFailureCount(false);
      const snapshot = buildHealthSnapshot(snapshotInput());
      response.statusCode = snapshot.status === "ok" ? 200 : 503;
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(snapshot));
      return;
    }
    if (request.url === "/metrics") {
      await refreshFailureCount(true);
      response.statusCode = 200;
      response.setHeader("content-type", "text/plain; version=0.0.4");
      response.end(renderMetrics(snapshotInput()));
      return;
    }
    response.statusCode = 404;
    response.end("not found");
  };

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const held = await deps.lock.acquire().catch((error) => {
        leader = false;
        throw error;
      });
      if (held !== leader) {
        console.log(`[indexer] ${held ? "acquired leadership" : "following another leader"}`);
      }
      leader = held;
      if (!leader) {
        lastRunError = null;
        lastSuccessAt = clock();
        return;
      }
      const results = await deps.indexer.runOnce();
      const finishedAt = clock();
      contractStates = updateContractStates(contractStates, results, finishedAt);
      const failedResults = results.filter((result) => result.status === "failed");
      const skippedResults = results.filter((result) => result.status === "skipped");
      const inserted = results.reduce((sum, result) => sum + result.inserted, 0);
      const applied = results.reduce((sum, result) => sum + result.applied, 0);
      const failed = results.reduce((sum, result) => sum + result.failed, 0);
      if (inserted > 0 || applied > 0 || failed > 0) {
        console.log(`[indexer] inserted=${inserted} applied=${applied} failed=${failed}`);
      }
      if (failedResults.length > 0) {
        lastRunError = `${failedResults.length} contract(s) failed: ${failedResults
          .map((result) => result.contract)
          .join(", ")}`;
        runFailuresTotal += 1;
        console.error(`[indexer] ${lastRunError}`);
      } else {
        lastRunError = null;
        lastSuccessAt = finishedAt;
      }
      if (skippedResults.length > 0) {
        console.warn(
          `[indexer] skipped contracts without an id: ${skippedResults
            .map((result) => result.contract)
            .join(", ")}`,
        );
      }
    } catch (error) {
      lastRunError = error instanceof Error ? error.message : String(error);
      runFailuresTotal += 1;
      console.error(`[indexer] run failed: ${lastRunError}`);
    } finally {
      lastAttemptAt = clock();
      running = false;
    }
  };

  return { handler, tick, getState: snapshotInput };
}
