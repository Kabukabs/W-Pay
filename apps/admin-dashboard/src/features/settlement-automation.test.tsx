import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  SettlementAutomationStatus,
  SettlementRunSummary,
  WPayApi,
} from "@wpay/sdk/api";
import { clearPanelState } from "@wpay/hooks/tabs";
import SettlementAutomationPanel from "./settlement-automation";

const WALLET = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
const TOKEN = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";

const STATUS: SettlementAutomationStatus = {
  mode: "prepare",
  operatorAddress: WALLET,
  executorAvailable: true,
  items: [
    {
      id: "set_failed_1",
      token: TOKEN,
      status: "CLOSED",
      total: "15000000",
      periodStart: "2026-12-18T00:00:00.000Z",
      periodEnd: "2026-12-19T00:00:00.000Z",
      windowIdOnChain: "12",
      txHash: null,
      attempts: 2,
      lastError: "horizon timeout",
      lastAttemptAt: "2026-12-19T00:00:00.000Z",
      nextAttemptAt: "2026-12-19T00:05:00.000Z",
      terminalAt: null,
      createdAt: "2026-12-18T00:00:00.000Z",
      executedAt: null,
      entries: [],
    },
    {
      id: "set_done_1",
      token: TOKEN,
      status: "EXECUTED",
      total: "5000000",
      periodStart: "2026-12-17T00:00:00.000Z",
      periodEnd: "2026-12-18T00:00:00.000Z",
      windowIdOnChain: "11",
      txHash: "a".repeat(64),
      attempts: 1,
      lastError: null,
      lastAttemptAt: "2026-12-18T00:00:00.000Z",
      nextAttemptAt: null,
      terminalAt: null,
      createdAt: "2026-12-17T00:00:00.000Z",
      executedAt: "2026-12-18T00:00:00.000Z",
      entries: [],
    },
  ],
  nextCursor: null,
};

const RUN: SettlementRunSummary = {
  mode: "prepare",
  releasedPayments: 0,
  batchesCreated: 1,
  paymentsAssigned: 2,
  assignedTotal: "5000000",
  batches: [{ id: "set_done_1", token: TOKEN, total: "5000000", entries: 1 }],
  execution: { attempted: 0, executed: 0, pending: 0, failed: 0 },
  alerts: 0,
  errors: [],
};

function makeApi() {
  const adminSettlements = {
    automation: vi.fn().mockResolvedValue(STATUS),
    run: vi.fn().mockResolvedValue(RUN),
    retry: vi.fn().mockResolvedValue({ retrying: true, nextAttemptAt: "2026-12-19T00:00:00.000Z" }),
    reconciliation: vi.fn(),
  };
  return {
    api: { adminSettlements } as unknown as WPayApi,
    adminSettlements,
  };
}

describe("SettlementAutomationPanel", () => {
  beforeEach(() => {
    clearPanelState();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    clearPanelState();
  });

  it("renders automation mode, failed batches, attempts, errors and next retry", async () => {
    const { api } = makeApi();
    render(<SettlementAutomationPanel api={api} role="ADMIN" onMutated={vi.fn()} />);
    expect(await screen.findByText("horizon timeout")).toBeTruthy();
    expect(screen.getByText("prepare")).toBeTruthy();
    expect(screen.getByText("available")).toBeTruthy();
    expect(screen.getAllByText(/last attempt/).length).toBeGreaterThan(0);
    expect(
      screen.getAllByText(new Date("2026-12-19T00:05:00.000Z").toLocaleString()).length,
    ).toBeGreaterThan(0);
    expect(screen.getByText(/set_failed_1/)).toBeTruthy();
  });

  it("gates execute and retry controls for OPERATOR accounts", async () => {
    const { api, adminSettlements } = makeApi();
    render(<SettlementAutomationPanel api={api} role="OPERATOR" onMutated={vi.fn()} />);
    await screen.findByText("horizon timeout");

    const execute = screen.getByRole("button", { name: "Run execute pass" }) as HTMLButtonElement;
    expect(execute.disabled).toBe(true);
    expect(execute.getAttribute("aria-describedby")).toBe("settlement-automation-admin-only");
    expect(screen.getByText(/Signed execution and batch retries|Signed settlement execution and batch retries/)).toBeTruthy();

    const retry = screen.getByRole("button", { name: "Retry batch" }) as HTMLButtonElement;
    expect(retry.disabled).toBe(true);
    expect(retry.getAttribute("aria-describedby")).toBe("settlement-retry-admin-only");

    const prepare = screen.getByRole("button", { name: "Run prepare pass" });
    fireEvent.click(prepare);
    await waitFor(() => expect(adminSettlements.run).toHaveBeenCalledWith({ execute: false }));
    fireEvent.click(execute);
    fireEvent.click(retry);
    expect(adminSettlements.run).toHaveBeenCalledTimes(1);
    expect(adminSettlements.retry).not.toHaveBeenCalled();
  });

  it("confirms ADMIN execute runs and refreshes on success", async () => {
    const { api, adminSettlements } = makeApi();
    const onMutated = vi.fn();
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false);
    render(<SettlementAutomationPanel api={api} role="ADMIN" onMutated={onMutated} />);
    await screen.findByText("horizon timeout");

    const execute = screen.getByRole("button", { name: "Run execute pass" });
    fireEvent.click(execute);
    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/execute mode/i));
    expect(adminSettlements.run).not.toHaveBeenCalled();

    confirm.mockReturnValueOnce(true);
    adminSettlements.run.mockResolvedValueOnce({ ...RUN, mode: "execute" });
    fireEvent.click(execute);
    await waitFor(() =>
      expect(adminSettlements.run).toHaveBeenCalledWith({ execute: true }),
    );
    expect(await screen.findByText(/Automation execute run complete/)).toBeTruthy();
    expect(onMutated).toHaveBeenCalled();
    expect(adminSettlements.automation.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("requires confirmation before retrying a batch and refreshes state", async () => {
    const { api, adminSettlements } = makeApi();
    const onMutated = vi.fn();
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false);
    render(<SettlementAutomationPanel api={api} role="ADMIN" onMutated={onMutated} />);
    await screen.findByText("horizon timeout");

    const retry = screen.getByRole("button", { name: "Retry batch" }) as HTMLButtonElement;
    expect(retry.disabled).toBe(false);
    fireEvent.click(retry);
    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/Retry this failed settlement batch/i));
    expect(adminSettlements.retry).not.toHaveBeenCalled();

    confirm.mockReturnValueOnce(true);
    fireEvent.click(retry);
    await waitFor(() => expect(adminSettlements.retry).toHaveBeenCalledWith("set_failed_1"));
    expect(await screen.findByText(/queued for retry/)).toBeTruthy();
    expect(onMutated).toHaveBeenCalled();
    expect(adminSettlements.automation.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("shows API errors as alerts", async () => {
    const { api, adminSettlements } = makeApi();
    adminSettlements.automation.mockRejectedValue(new Error("automation endpoint unavailable"));
    render(<SettlementAutomationPanel api={api} role="ADMIN" onMutated={vi.fn()} />);
    expect(await screen.findByText("automation endpoint unavailable")).toBeTruthy();
  });

  it("prevents duplicate run submissions while a run is busy", async () => {
    let release!: (value: SettlementRunSummary) => void;
    const pending = new Promise<SettlementRunSummary>((resolve) => {
      release = resolve;
    });
    const { api, adminSettlements } = makeApi();
    adminSettlements.run.mockReturnValue(pending);
    render(<SettlementAutomationPanel api={api} role="ADMIN" onMutated={vi.fn()} />);
    await screen.findByText("horizon timeout");

    const prepare = screen.getByRole("button", { name: "Run prepare pass" });
    fireEvent.click(prepare);
    fireEvent.click(prepare);
    expect(adminSettlements.run).toHaveBeenCalledTimes(1);
    expect((prepare as HTMLButtonElement).disabled).toBe(true);
    release(RUN);
    await screen.findByText(/Automation prepare run complete/);
  });
});
