import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReplayResult, WPayApi } from "@wpay/sdk/api";
import { clearPanelState } from "@wpay/hooks/tabs";
import IndexerReplayPanel from "./indexer-replay";

const CONTRACT = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";

const RESULT: ReplayResult = {
  contractId: CONTRACT,
  fromLedger: 100,
  pages: 2,
  fetched: 10,
  inserted: 8,
  skipped: 2,
  applied: 8,
  failed: 0,
  lastLedger: 200,
  done: true,
};

function makeApi() {
  const admin = {
    indexerReplay: vi.fn().mockResolvedValue(RESULT),
  };
  return {
    api: { admin } as unknown as WPayApi,
    admin,
  };
}

function renderPanel(
  api: WPayApi,
  role: "ADMIN" | "OPERATOR",
  contracts = ["paymentRouter", "refundManager"],
) {
  const onReplayed = vi.fn();
  render(
    <IndexerReplayPanel api={api} role={role} contracts={contracts} onReplayed={onReplayed} />,
  );
  return { onReplayed };
}

describe("IndexerReplayPanel", () => {
  beforeEach(() => {
    clearPanelState();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    clearPanelState();
  });

  it("disables replay controls for OPERATOR accounts with an explanation", async () => {
    const { api, admin } = makeApi();
    renderPanel(api, "OPERATOR");
    const submit = screen.getByRole("button", { name: "Run replay" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    expect(submit.getAttribute("aria-describedby")).toBe("indexer-replay-admin-only");
    expect(screen.getByLabelText("Contract")).toHaveProperty("disabled", true);
    expect(screen.getByLabelText("From ledger (optional)")).toHaveProperty("disabled", true);
    expect(screen.getByLabelText("Max pages")).toHaveProperty("disabled", true);
    expect(screen.getByText(/Indexer replay is restricted to ADMIN accounts/)).toBeTruthy();

    fireEvent.click(submit);
    await waitFor(() => expect(admin.indexerReplay).not.toHaveBeenCalled());
  });

  it("validates contract, fromLedger and maxPages before confirming", async () => {
    const { api, admin } = makeApi();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    renderPanel(api, "ADMIN");
    const submit = screen.getByRole("button", { name: "Run replay" });

    fireEvent.click(submit);
    expect(await screen.findByText("Select a contract to replay.")).toBeTruthy();
    expect(confirm).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Contract"), { target: { value: "paymentRouter" } });
    fireEvent.change(screen.getByLabelText("From ledger (optional)"), {
      target: { value: "-1" },
    });
    fireEvent.change(screen.getByLabelText("Max pages"), { target: { value: "51" } });
    fireEvent.click(submit);
    expect(await screen.findByText(/non-negative integer/)).toBeTruthy();
    expect(screen.getByText(/between 1 and 50/)).toBeTruthy();
    expect(confirm).not.toHaveBeenCalled();
    expect(admin.indexerReplay).not.toHaveBeenCalled();
  });

  it("requires confirmation, submits bounded replay input and renders result counts", async () => {
    const { api, admin } = makeApi();
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false);
    const { onReplayed } = renderPanel(api, "ADMIN");

    fireEvent.change(screen.getByLabelText("Contract"), { target: { value: "paymentRouter" } });
    fireEvent.change(screen.getByLabelText("From ledger (optional)"), {
      target: { value: "100" },
    });
    fireEvent.change(screen.getByLabelText("Max pages"), { target: { value: "2" } });
    const submit = screen.getByRole("button", { name: "Run replay" });
    fireEvent.click(submit);
    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/checkpoint.*audit log/i));
    expect(admin.indexerReplay).not.toHaveBeenCalled();

    confirm.mockReturnValueOnce(true);
    fireEvent.click(submit);
    await waitFor(() =>
      expect(admin.indexerReplay).toHaveBeenCalledWith({
        contract: "paymentRouter",
        fromLedger: 100,
        maxPages: 2,
      }),
    );
    expect(await screen.findByText("Last replay result")).toBeTruthy();
    expect(screen.getByText("Replay is complete.")).toBeTruthy();
    expect(screen.getByText("Fetched")).toBeTruthy();
    expect(screen.getByText("Inserted")).toBeTruthy();
    expect(screen.getByText("Skipped")).toBeTruthy();
    expect(screen.getByText("true")).toBeTruthy();
    expect(onReplayed).toHaveBeenCalledTimes(1);
  });

  it("supports continuing a replay when done is false without rewinding fromLedger", async () => {
    const { api, admin } = makeApi();
    admin.indexerReplay
      .mockResolvedValueOnce({ ...RESULT, done: false })
      .mockResolvedValueOnce({ ...RESULT, fromLedger: 200, lastLedger: 300, done: true });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    renderPanel(api, "ADMIN");

    fireEvent.change(screen.getByLabelText("Contract"), { target: { value: "paymentRouter" } });
    fireEvent.change(screen.getByLabelText("From ledger (optional)"), {
      target: { value: "100" },
    });
    fireEvent.change(screen.getByLabelText("Max pages"), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Run replay" }));
    await screen.findByText(/Replay is not complete/);
    const continueButton = screen.getByRole("button", { name: "Continue replay" });
    fireEvent.click(continueButton);
    await waitFor(() =>
      expect(admin.indexerReplay).toHaveBeenLastCalledWith({
        contract: "paymentRouter",
        maxPages: 2,
      }),
    );
    expect(await screen.findByText("Replay is complete.")).toBeTruthy();
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it("shows API errors as alerts", async () => {
    const { api, admin } = makeApi();
    admin.indexerReplay.mockRejectedValueOnce(
      new Error("contract paymentRouter is not configured"),
    );
    vi.spyOn(window, "confirm").mockReturnValue(true);
    renderPanel(api, "ADMIN");
    fireEvent.change(screen.getByLabelText("Contract"), { target: { value: "paymentRouter" } });
    fireEvent.click(screen.getByRole("button", { name: "Run replay" }));
    expect(await screen.findByText("contract paymentRouter is not configured")).toBeTruthy();
  });
});
