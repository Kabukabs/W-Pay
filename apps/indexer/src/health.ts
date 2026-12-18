import type { RpcHealthReport } from "@wpay/sdk";
import type { IngestResult, IngestStatus } from "./indexer";

/** Last observed state for one configured contract, kept across ticks. */
export interface ContractRunState {
  contract: string;
  contractId: string;
  status: IngestStatus;
  fetched: number;
  inserted: number;
  skipped: number;
  applied: number;
  failed: number;
  lastLedger: number;
  error: string | null;
  lastRunAt: string;
  lastSuccessLedger: number | null;
  lastSuccessAt: string | null;
}

export interface IndexerHealthInput {
  leader: boolean;
  lastRun: Date;
  lastAttemptAt?: Date;
  lastSuccessAt?: Date | null;
  lastError: string | null;
  lastRunError?: string | null;
  lastDatabaseError?: string | null;
  databaseUp?: boolean;
  runFailuresTotal?: number;
  metricsErrorsTotal?: number;
  unresolvedFailures: number;
  unresolvedGaps?: number;
  rpc?: RpcHealthReport | null;
  contractStates: Record<string, ContractRunState>;
}

export interface IndexerHealthSnapshot {
  status: "ok" | "degraded";
  role: "leader" | "follower";
  lastRun: string;
  lastAttemptAt: string;
  lastSuccessAt: string | null;
  lastError: string | null;
  lastRunError: string | null;
  lastDatabaseError: string | null;
  databaseUp: boolean;
  unresolvedFailures: number;
  unresolvedGaps: number;
  contracts: number;
  failedContracts: string[];
  rpc: RpcHealthReport | null;
  perContract: Record<string, ContractRunState>;
}

/**
 * Folds one run's per-contract results into the previous state map. A failure
 * replaces the status and error without overwriting the last success details,
 * so operators can see how long a contract has been failing.
 */
export function updateContractStates(
  previous: Record<string, ContractRunState>,
  results: IngestResult[],
  at: Date,
): Record<string, ContractRunState> {
  const next: Record<string, ContractRunState> = { ...previous };
  const runAt = at.toISOString();
  for (const result of results) {
    const prior = previous[result.contract];
    const succeeded = result.status === "succeeded";
    next[result.contract] = {
      contract: result.contract,
      contractId: result.contractId,
      status: result.status,
      fetched: result.fetched,
      inserted: result.inserted,
      skipped: result.skipped,
      applied: result.applied,
      failed: result.failed,
      lastLedger: result.lastLedger,
      error: result.error ?? null,
      lastRunAt: runAt,
      lastSuccessLedger: succeeded ? result.lastLedger : (prior?.lastSuccessLedger ?? null),
      lastSuccessAt: succeeded ? runAt : (prior?.lastSuccessAt ?? null),
    };
  }
  return next;
}

export function buildHealthSnapshot(input: IndexerHealthInput): IndexerHealthSnapshot {
  const states = Object.values(input.contractStates).sort((a, b) =>
    a.contract.localeCompare(b.contract),
  );
  const failedContracts = states
    .filter((state) => state.status === "failed")
    .map((state) => state.contract);
  const unresolvedGaps = input.unresolvedGaps ?? 0;
  const lastAttemptAt = input.lastAttemptAt ?? input.lastRun;
  const lastSuccessAt = input.lastSuccessAt === undefined ? input.lastRun : input.lastSuccessAt;
  const lastRunError = input.lastRunError !== undefined ? input.lastRunError : input.lastError;
  const lastDatabaseError = input.lastDatabaseError ?? null;
  const databaseUp = input.databaseUp ?? !lastDatabaseError;
  const degraded =
    Boolean(input.lastError) ||
    Boolean(lastRunError) ||
    Boolean(lastDatabaseError) ||
    input.unresolvedFailures > 0 ||
    unresolvedGaps > 0 ||
    failedContracts.length > 0 ||
    input.rpc?.status === "down";
  return {
    status: degraded ? "degraded" : "ok",
    role: input.leader ? "leader" : "follower",
    lastRun: input.lastRun.toISOString(),
    lastAttemptAt: lastAttemptAt.toISOString(),
    lastSuccessAt: lastSuccessAt ? lastSuccessAt.toISOString() : null,
    lastError: lastRunError ?? lastDatabaseError,
    lastRunError,
    lastDatabaseError,
    databaseUp,
    unresolvedFailures: input.unresolvedFailures,
    unresolvedGaps,
    contracts: states.length,
    failedContracts,
    rpc: input.rpc ?? null,
    perContract: Object.fromEntries(states.map((state) => [state.contract, state])),
  };
}

function metricLabel(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

export function renderMetrics(input: IndexerHealthInput): string {
  const states = Object.values(input.contractStates).sort((a, b) =>
    a.contract.localeCompare(b.contract),
  );
  const failed = states.filter((state) => state.status === "failed").length;
  const lastAttemptAt = input.lastAttemptAt ?? input.lastRun;
  const lastSuccessAt = input.lastSuccessAt === undefined ? input.lastRun : input.lastSuccessAt;
  const successSeconds = lastSuccessAt ? Math.floor(lastSuccessAt.getTime() / 1000) : 0;
  const attemptSeconds = Math.floor(lastAttemptAt.getTime() / 1000);
  const lastRunError = input.lastRunError !== undefined ? input.lastRunError : input.lastError;
  const databaseUp = input.databaseUp ?? !input.lastDatabaseError;
  const lastRunOk = lastRunError === null && failed === 0;
  const lines = [
    "# TYPE wpay_indexer_last_run_timestamp_seconds gauge",
    `wpay_indexer_last_run_timestamp_seconds ${successSeconds}`,
    "# TYPE wpay_indexer_last_success_timestamp_seconds gauge",
    `wpay_indexer_last_success_timestamp_seconds ${successSeconds}`,
    "# TYPE wpay_indexer_last_attempt_timestamp_seconds gauge",
    `wpay_indexer_last_attempt_timestamp_seconds ${attemptSeconds}`,
    "# TYPE wpay_indexer_last_run_ok gauge",
    `wpay_indexer_last_run_ok ${lastRunOk ? 1 : 0}`,
    "# TYPE wpay_indexer_database_up gauge",
    `wpay_indexer_database_up ${databaseUp ? 1 : 0}`,
    "# TYPE wpay_indexer_run_failures_total counter",
    `wpay_indexer_run_failures_total ${input.runFailuresTotal ?? 0}`,
    "# TYPE wpay_indexer_metrics_errors_total counter",
    `wpay_indexer_metrics_errors_total ${input.metricsErrorsTotal ?? 0}`,
    "# TYPE wpay_indexer_unresolved_failures gauge",
    `wpay_indexer_unresolved_failures ${input.unresolvedFailures}`,
    "# TYPE wpay_indexer_unresolved_gaps gauge",
    `wpay_indexer_unresolved_gaps ${input.unresolvedGaps ?? 0}`,
    "# TYPE wpay_indexer_leader gauge",
    `wpay_indexer_leader ${input.leader ? 1 : 0}`,
    "# TYPE wpay_indexer_contracts_failed gauge",
    `wpay_indexer_contracts_failed ${failed}`,
  ];
  if (states.length > 0) {
    lines.push("# TYPE wpay_indexer_contract_status gauge");
    for (const state of states) {
      const label = metricLabel(state.contract);
      lines.push(
        `wpay_indexer_contract_status{contract="${label}"} ${state.status === "succeeded" ? 1 : 0}`,
      );
    }
    lines.push("# TYPE wpay_indexer_contract_last_ledger gauge");
    for (const state of states) {
      const label = metricLabel(state.contract);
      lines.push(`wpay_indexer_contract_last_ledger{contract="${label}"} ${state.lastLedger}`);
    }
    const successes = states.filter((state) => state.lastSuccessAt !== null);
    if (successes.length > 0) {
      lines.push("# TYPE wpay_indexer_contract_last_success_timestamp_seconds gauge");
      for (const state of successes) {
        const label = metricLabel(state.contract);
        const seconds = Math.floor(Date.parse(state.lastSuccessAt!) / 1000);
        lines.push(
          `wpay_indexer_contract_last_success_timestamp_seconds{contract="${label}"} ${seconds}`,
        );
      }
    }
  }
  if (input.rpc) {
    lines.push(
      "# TYPE wpay_indexer_rpc_healthy_endpoints gauge",
      `wpay_indexer_rpc_healthy_endpoints ${input.rpc.healthyEndpoints}`,
      "# TYPE wpay_indexer_rpc_open_endpoints gauge",
      `wpay_indexer_rpc_open_endpoints ${input.rpc.openEndpoints}`,
    );
  }
  return `${lines.join("\n")}\n`;
}
