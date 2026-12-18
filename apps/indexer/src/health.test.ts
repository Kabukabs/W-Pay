import { describe, expect, it } from "vitest";
import type { IngestResult } from "./indexer";
import { buildHealthSnapshot, renderMetrics, updateContractStates } from "./health";

function result(overrides: Partial<IngestResult>): IngestResult {
  return {
    contract: "paymentRouter",
    contractId: "C_PAY",
    status: "succeeded",
    fetched: 0,
    inserted: 0,
    skipped: 0,
    applied: 0,
    failed: 0,
    lastLedger: 100,
    ...overrides,
  };
}

describe("indexer health and metrics", () => {
  it("tracks per-contract status and keeps the last success across a failure", () => {
    const t0 = new Date("2026-12-17T10:00:00.000Z");
    const t1 = new Date("2026-12-17T10:01:00.000Z");
    const first = updateContractStates(
      {},
      [
        result({ contract: "paymentRouter", contractId: "C_PAY", lastLedger: 120 }),
        result({ contract: "merchantRegistry", contractId: "C_REG", lastLedger: 122 }),
      ],
      t0,
    );
    const second = updateContractStates(
      first,
      [
        result({
          contract: "paymentRouter",
          contractId: "C_PAY",
          status: "failed",
          inserted: 0,
          applied: 0,
          failed: 0,
          lastLedger: 120,
          error: "RPC timeout",
        }),
        result({ contract: "merchantRegistry", contractId: "C_REG", lastLedger: 125 }),
      ],
      t1,
    );

    const snapshot = buildHealthSnapshot({
      leader: true,
      lastRun: t1,
      lastError: "1 contract(s) failed: paymentRouter",
      unresolvedFailures: 0,
      contractStates: second,
    });

    expect(snapshot.status).toBe("degraded");
    expect(snapshot.role).toBe("leader");
    expect(snapshot.failedContracts).toEqual(["paymentRouter"]);
    expect(snapshot.contracts).toBe(2);
    expect(snapshot.perContract.paymentRouter).toMatchObject({
      status: "failed",
      error: "RPC timeout",
      lastLedger: 120,
      lastSuccessLedger: 120,
      lastSuccessAt: t0.toISOString(),
      lastRunAt: t1.toISOString(),
    });
    expect(snapshot.perContract.merchantRegistry).toMatchObject({
      status: "succeeded",
      error: null,
      lastLedger: 125,
      lastSuccessLedger: 125,
      lastSuccessAt: t1.toISOString(),
    });

    const metrics = renderMetrics({
      leader: true,
      lastRun: t1,
      lastError: snapshot.lastError,
      unresolvedFailures: 0,
      contractStates: second,
    });
    expect(metrics).toContain("wpay_indexer_contracts_failed 1");
    expect(metrics).toContain('wpay_indexer_contract_status{contract="paymentRouter"} 0');
    expect(metrics).toContain('wpay_indexer_contract_status{contract="merchantRegistry"} 1');
    expect(metrics).toContain('wpay_indexer_contract_last_ledger{contract="paymentRouter"} 120');
    expect(metrics).toContain(
      `wpay_indexer_contract_last_success_timestamp_seconds{contract="paymentRouter"} ${Math.floor(
        t0.getTime() / 1000,
      )}`,
    );
  });

  it("reports ok only when every contract succeeded and there are no unresolved failures", () => {
    const at = new Date("2026-12-17T10:05:00.000Z");
    const states = updateContractStates(
      {},
      [result({ contract: "paymentRouter", contractId: "C_PAY", lastLedger: 130 })],
      at,
    );
    const healthy = buildHealthSnapshot({
      leader: false,
      lastRun: at,
      lastError: null,
      unresolvedFailures: 0,
      contractStates: states,
    });
    expect(healthy.status).toBe("ok");
    expect(healthy.failedContracts).toEqual([]);
    expect(healthy.role).toBe("follower");

    const withDeadLetters = buildHealthSnapshot({
      leader: true,
      lastRun: at,
      lastError: null,
      unresolvedFailures: 2,
      contractStates: states,
    });
    expect(withDeadLetters.status).toBe("degraded");

    const skipped = updateContractStates(
      {},
      [result({ contract: "paymentRouter", status: "skipped", contractId: "", lastLedger: 0 })],
      at,
    );
    const skippedSnapshot = buildHealthSnapshot({
      leader: true,
      lastRun: at,
      lastError: null,
      unresolvedFailures: 0,
      contractStates: skipped,
    });
    expect(skippedSnapshot.failedContracts).toEqual([]);
    expect(renderMetrics({
      leader: true,
      lastRun: at,
      lastError: null,
      unresolvedFailures: 0,
      contractStates: skipped,
    })).toContain('wpay_indexer_contract_status{contract="paymentRouter"} 0');
  });

  it("exposes aggregated RPC endpoint health and degrades when all endpoints are down", () => {
    const at = new Date("2026-12-17T10:06:00.000Z");
    const states = updateContractStates(
      {},
      [result({ contract: "paymentRouter", contractId: "C_PAY", lastLedger: 131 })],
      at,
    );
    const rpc = {
      status: "degraded" as const,
      totalEndpoints: 2,
      healthyEndpoints: 1,
      openEndpoints: 1,
      endpoints: [],
      lastEndpoint: "https://rpc-2.example",
    };
    const degradedSnapshot = buildHealthSnapshot({
      leader: true,
      lastRun: at,
      lastError: null,
      unresolvedFailures: 0,
      rpc,
      contractStates: states,
    });
    expect(degradedSnapshot.status).toBe("ok");
    expect(degradedSnapshot.rpc).toEqual(rpc);
    expect(renderMetrics({
      leader: true,
      lastRun: at,
      lastError: null,
      unresolvedFailures: 0,
      rpc,
      contractStates: states,
    })).toContain("wpay_indexer_rpc_healthy_endpoints 1");

    const downSnapshot = buildHealthSnapshot({
      leader: true,
      lastRun: at,
      lastError: null,
      unresolvedFailures: 0,
      rpc: { ...rpc, status: "down", healthyEndpoints: 0, openEndpoints: 2 },
      contractStates: states,
    });
    expect(downSnapshot.status).toBe("degraded");
  });
});
