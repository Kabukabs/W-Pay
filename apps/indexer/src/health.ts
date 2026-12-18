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
  lastError: string | null;
  unresolvedFailures: number;
  unresolvedGaps?: number;
  contractStates: Record<string, ContractRunState>;
}

export interface IndexerHealthSnapshot {
  status: "ok" | "degraded";
  role: "leader" | "follower";
  lastRun: string;
  lastError: string | null;
  unresolvedFailures: number;
  unresolvedGaps: number;
  contracts: number;
  failedContracts: string[];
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
  const degraded =
    Boolean(input.lastError) ||
    input.unresolvedFailures > 0 ||
    unresolvedGaps > 0 ||
    failedContracts.length > 0;
  return {
    status: degraded ? "degraded" : "ok",
    role: input.leader ? "leader" : "follower",
    lastRun: input.lastRun.toISOString(),
    lastError: input.lastError,
    unresolvedFailures: input.unresolvedFailures,
    unresolvedGaps,
    contracts: states.length,
    failedContracts,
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
  const lines = [
    "# TYPE wpay_indexer_last_run_timestamp_seconds gauge",
    `wpay_indexer_last_run_timestamp_seconds ${Math.floor(input.lastRun.getTime() / 1000)}`,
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
  return `${lines.join("\n")}\n`;
}
