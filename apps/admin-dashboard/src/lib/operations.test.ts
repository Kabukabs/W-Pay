import { describe, expect, it } from "vitest";
import type { ConsistencyReport, SettlementAutomationRecord } from "@wpay/sdk/api";
import {
  consistencyInvariantFlags,
  failingFlags,
  isRetryableBatch,
  parseReconciliationFilters,
  parseReplayInput,
  settlementInvariantFlags,
} from "./operations";

function batch(overrides: Partial<SettlementAutomationRecord> = {}): SettlementAutomationRecord {
  return {
    id: "set_auto_1",
    token: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
    status: "CLOSED",
    total: "1000000",
    periodStart: "2026-12-18T00:00:00.000Z",
    periodEnd: "2026-12-19T00:00:00.000Z",
    windowIdOnChain: null,
    txHash: null,
    attempts: 0,
    lastError: null,
    lastAttemptAt: null,
    nextAttemptAt: null,
    terminalAt: null,
    createdAt: "2026-12-18T00:00:00.000Z",
    executedAt: null,
    entries: [],
    ...overrides,
  };
}

describe("replay form validation", () => {
  it("accepts a valid contract and bounded page count", () => {
    expect(
      parseReplayInput(
        { contract: "paymentRouter", fromLedger: "100", maxPages: "5" },
        ["paymentRouter", "refundManager"],
      ),
    ).toEqual({
      errors: {},
      input: { contract: "paymentRouter", fromLedger: 100, maxPages: 5 },
    });
  });

  it("omits fromLedger when left empty and defaults maxPages", () => {
    expect(parseReplayInput({ contract: "paymentRouter", fromLedger: "", maxPages: "" }).input).toBeUndefined();
    expect(
      parseReplayInput({ contract: "paymentRouter", fromLedger: "  ", maxPages: "10" }).input,
    ).toEqual({ contract: "paymentRouter", maxPages: 10 });
  });

  it("rejects missing or unconfigured contracts", () => {
    expect(parseReplayInput({ contract: "", fromLedger: "", maxPages: "10" }).errors.contract).toMatch(
      /Select a contract/,
    );
    expect(
      parseReplayInput({ contract: "unknown", fromLedger: "", maxPages: "10" }, ["paymentRouter"])
        .errors.contract,
    ).toMatch(/paymentRouter/);
  });

  it("rejects invalid fromLedger values", () => {
    for (const fromLedger of ["-1", "1.5", "abc", "NaN", "1e3"]) {
      expect(
        parseReplayInput({ contract: "paymentRouter", fromLedger, maxPages: "10" }).errors
          .fromLedger,
      ).toMatch(/non-negative integer/);
    }
  });

  it("validates maxPages between 1 and 50", () => {
    for (const maxPages of ["0", "51", "-5", "2.5", "abc", ""]) {
      expect(
        parseReplayInput({ contract: "paymentRouter", fromLedger: "", maxPages }).errors.maxPages,
      ).toMatch(/between 1 and 50/);
    }
    for (const maxPages of ["1", "50"]) {
      expect(
        parseReplayInput({ contract: "paymentRouter", fromLedger: "", maxPages }).errors.maxPages,
      ).toBeUndefined();
    }
  });
});

describe("reconciliation filters", () => {
  it("passes optional merchant and native or contract token filters", () => {
    expect(
      parseReconciliationFilters({
        merchantId: " mer_1 ",
        token: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
      }),
    ).toEqual({
      errors: {},
      query: { merchantId: "mer_1", token: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4" },
    });
    expect(parseReconciliationFilters({ merchantId: "", token: "native" })).toEqual({
      errors: {},
      query: { token: "native" },
    });
  });

  it("rejects malformed tokens without issuing a filter", () => {
    const parsed = parseReconciliationFilters({ merchantId: "", token: "not-a-token" });
    expect(parsed.errors.token).toMatch(/contract id/);
    expect(parsed.query).toEqual({});
  });
});

describe("retryable automation batches", () => {
  it("flags failed, parked and errored batches", () => {
    expect(isRetryableBatch(batch({ status: "FAILED" }))).toBe(true);
    expect(isRetryableBatch(batch({ terminalAt: "2026-12-19T00:00:00.000Z" }))).toBe(true);
    expect(isRetryableBatch(batch({ lastError: "boom" }))).toBe(true);
    expect(isRetryableBatch(batch({ attempts: 2 }))).toBe(true);
    expect(isRetryableBatch(batch({ nextAttemptAt: "2026-12-19T00:00:00.000Z" }))).toBe(true);
  });

  it("does not flag fresh, executed or cancelled batches", () => {
    expect(isRetryableBatch(batch())).toBe(false);
    expect(isRetryableBatch(batch({ status: "EXECUTED", lastError: "old" }))).toBe(false);
    expect(isRetryableBatch(batch({ status: "CANCELLED", attempts: 1 }))).toBe(false);
  });
});

describe("invariant flags", () => {
  it("highlights non-zero settlement invariants and mismatch entries", () => {
    const flags = settlementInvariantFlags({
      settledWithoutTx: 2,
      paidInvoicesWithoutPayment: 0,
      executedWithoutTx: 0,
      unallocatedPayments: 1,
      windowTotalMismatch: [{ id: "w1", total: "10", entryTotal: "9" }],
    });
    expect(failingFlags(flags).map((flag) => flag.key)).toEqual([
      "settledWithoutTx",
      "unallocatedPayments",
      "windowTotalMismatch",
    ]);
  });

  it("highlights non-zero consistency invariants", () => {
    const flags = consistencyInvariantFlags({
      settledWithoutContractLink: 0,
      paidInvoicesWithoutPayment: 3,
      executedWindowsWithoutTx: 0,
      unknownEvents: 4,
      feeDriftPayments: 0,
    } satisfies ConsistencyReport["invariants"]);
    expect(failingFlags(flags).map((flag) => flag.key)).toEqual([
      "paidInvoicesWithoutPayment",
      "unknownEvents",
    ]);
  });
});
