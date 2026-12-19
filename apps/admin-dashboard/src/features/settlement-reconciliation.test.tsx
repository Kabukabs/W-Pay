import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SettlementReconciliationRecord, WPayApi } from "@wpay/sdk/api";
import { clearPanelState } from "@wpay/hooks/tabs";
import SettlementReconciliationPanel from "./settlement-reconciliation";

const TOKEN = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";

const RECORD: SettlementReconciliationRecord = {
  generatedAt: "2026-12-19T00:00:00.000Z",
  filters: { merchantId: null, token: null },
  settings: {
    mode: "prepare",
    holdHours: 24,
    maxEntries: 100,
    retryMinutes: 5,
    alertMinutes: 30,
    executorAvailable: true,
  },
  tokens: [
    {
      token: TOKEN,
      payments: {
        count: 4,
        gross: "20000000",
        fees: "500000",
        refunded: "0",
        payable: "19500000",
        allocated: "15000000",
        unallocated: "4500000",
      },
      merchants: [
        {
          merchantId: "mer_1",
          name: "Indexed Store",
          settlementAddress: "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H",
          paymentCount: 4,
          gross: "20000000",
          fees: "500000",
          refunded: "0",
          payable: "19500000",
          allocated: "15000000",
        },
      ],
      windows: {
        byStatus: {
          OPEN: { token: TOKEN, status: "OPEN", count: 1, total: "15000000" },
        },
        stale: 1,
        failed: 0,
      },
      treasury: {
        feeRevenue: "500000",
        grossVolume: "20000000",
        refundedVolume: "0",
      },
      invariants: {
        settledWithoutTx: 2,
        paidInvoicesWithoutPayment: 0,
        executedWithoutTx: 0,
        unallocatedPayments: 0,
        windowTotalMismatch: [],
      },
    },
  ],
  invariants: {
    settledWithoutTx: 2,
    paidInvoicesWithoutPayment: 0,
    executedWithoutTx: 0,
    unallocatedPayments: 0,
    windowTotalMismatch: [],
  },
  payments: null,
  merchants: null,
  windows: null,
  treasury: null,
};

function makeApi() {
  const adminSettlements = {
    reconciliation: vi.fn().mockResolvedValue(RECORD),
  };
  return {
    api: { adminSettlements } as unknown as WPayApi,
    adminSettlements,
  };
}

describe("SettlementReconciliationPanel", () => {
  beforeEach(() => {
    clearPanelState();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    clearPanelState();
  });

  it("renders per-token totals, merchants, windows and highlights invariant failures", async () => {
    const { api } = makeApi();
    render(<SettlementReconciliationPanel api={api} />);
    expect(await screen.findByText(/Invariant failures detected/)).toBeTruthy();
    expect(screen.getAllByText(/Settled payments without tx \(2\)/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/attention required/).length).toBeGreaterThan(0);
    expect(screen.getByText("Indexed Store")).toBeTruthy();
    expect(screen.getByText("Unallocated")).toBeTruthy();
    expect(screen.getAllByText("1.95").length).toBeGreaterThan(0);
    expect(screen.getByText(/OPEN: 1/)).toBeTruthy();
  });

  it("validates token filters before calling the API", async () => {
    const { api, adminSettlements } = makeApi();
    render(<SettlementReconciliationPanel api={api} />);
    await waitFor(() => expect(adminSettlements.reconciliation).toHaveBeenCalledTimes(1));
    expect(adminSettlements.reconciliation).toHaveBeenCalledWith({});

    fireEvent.change(screen.getByLabelText("Token filter"), { target: { value: "not-a-token" } });
    fireEvent.click(screen.getByRole("button", { name: "Load reconciliation" }));
    expect((await screen.findAllByText(/Token must be a contract id/)).length).toBeGreaterThan(0);
    expect(adminSettlements.reconciliation).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByLabelText("Merchant filter"), { target: { value: "mer_1" } });
    fireEvent.change(screen.getByLabelText("Token filter"), { target: { value: "native" } });
    fireEvent.click(screen.getByRole("button", { name: "Load reconciliation" }));
    await waitFor(() =>
      expect(adminSettlements.reconciliation).toHaveBeenCalledWith({
        merchantId: "mer_1",
        token: "native",
      }),
    );
  });

  it("shows API errors as alerts", async () => {
    const { api, adminSettlements } = makeApi();
    adminSettlements.reconciliation.mockRejectedValueOnce(
      new Error("reconciliation request failed"),
    );
    render(<SettlementReconciliationPanel api={api} />);
    expect(await screen.findByText("reconciliation request failed")).toBeTruthy();
  });

  it("reports when all invariants are zero", async () => {
    const clean: SettlementReconciliationRecord = {
      ...RECORD,
      tokens: [],
      invariants: {
        settledWithoutTx: 0,
        paidInvoicesWithoutPayment: 0,
        executedWithoutTx: 0,
        unallocatedPayments: 0,
        windowTotalMismatch: [],
      },
    };
    const { api, adminSettlements } = makeApi();
    adminSettlements.reconciliation.mockResolvedValue(clean);
    render(<SettlementReconciliationPanel api={api} />);
    expect(await screen.findByText("All reconciliation invariants are zero.")).toBeTruthy();
    expect(screen.getByText("No reconciliation data")).toBeTruthy();
  });
});
