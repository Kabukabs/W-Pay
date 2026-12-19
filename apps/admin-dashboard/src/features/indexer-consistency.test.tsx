import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConsistencyReport, WPayApi } from "@wpay/sdk/api";
import { clearPanelState } from "@wpay/hooks/tabs";
import IndexerConsistencyPanel from "./indexer-consistency";

const CONTRACT = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";

function report(ok: boolean): ConsistencyReport {
  return {
    generatedAt: "2026-12-19T00:00:00.000Z",
    ok,
    contracts: [
      {
        contractId: CONTRACT,
        configured: true,
        lastLedger: 5698164,
        cursor: null,
        lagMinutes: ok ? 1 : 90,
        stale: !ok,
      },
    ],
    events: {
      total: 1200,
      byKind: { payment: 1000, settlement_opened: 200 },
      oldestLedger: 100,
      latestLedger: 5698164,
    },
    failures: {
      unresolved: ok ? 0 : 3,
      oldestUnresolvedAt: ok ? null : "2026-12-18T20:00:00.000Z",
      maxAttempts: ok ? 0 : 4,
    },
    gaps: {
      unresolved: 0,
      oldestDetectedAt: null,
      items: [],
    },
    invariants: {
      settledWithoutContractLink: 0,
      paidInvoicesWithoutPayment: ok ? 0 : 2,
      executedWindowsWithoutTx: 0,
      unknownEvents: 0,
      feeDriftPayments: 0,
    },
    pending: {
      escrows: 0,
      subscriptionPlans: 0,
      subscriptions: 0,
      settlementWindows: 0,
      stale: 0,
    },
    feeDriftPayments: { count: 0, items: [] },
  };
}

function makeApi(value: ConsistencyReport) {
  const admin = {
    indexerConsistency: vi.fn().mockResolvedValue(value),
  };
  return {
    api: { admin } as unknown as WPayApi,
    admin,
  };
}

describe("IndexerConsistencyPanel", () => {
  beforeEach(() => {
    clearPanelState();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    clearPanelState();
  });

  it("renders OK consistency checkpoints and refreshes on demand", async () => {
    const { api, admin } = makeApi(report(true));
    render(<IndexerConsistencyPanel api={api} />);
    expect(await screen.findByText("Indexer consistency is OK.")).toBeTruthy();
    expect(screen.getByText("OK")).toBeTruthy();
    expect(screen.getByText("5698164")).toBeTruthy();
    expect(screen.getByText("Fresh")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Refresh consistency" }));
    await waitFor(() => expect(admin.indexerConsistency).toHaveBeenCalledTimes(2));
  });

  it("shows degraded state, stale checkpoints, failures and failing invariants", async () => {
    const { api } = makeApi(report(false));
    render(<IndexerConsistencyPanel api={api} />);
    expect(await screen.findByText(/Indexer consistency is degraded/)).toBeTruthy();
    expect(screen.getByText("Degraded")).toBeTruthy();
    expect(screen.getByText("Stale")).toBeTruthy();
    expect(screen.getByText(/Paid invoices without payment \(2\)/)).toBeTruthy();
    expect(screen.getByText(/attention required/)).toBeTruthy();
  });

  it("shows API errors as alerts", async () => {
    const { api, admin } = makeApi(report(false));
    admin.indexerConsistency.mockRejectedValueOnce(new Error("consistency unavailable"));
    render(<IndexerConsistencyPanel api={api} />);
    expect(await screen.findByText("consistency unavailable")).toBeTruthy();
  });
});
