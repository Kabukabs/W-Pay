import type {
  ConsistencyReport,
  IndexerReplayInput,
  SettlementAutomationRecord,
  SettlementReconciliationInvariants,
} from "@wpay/sdk/api";

const TOKEN_PATTERN = /^C[A-Z2-7]{55}$/;

export interface ReplayFormValues {
  contract: string;
  fromLedger: string;
  maxPages: string;
}

export interface ReplayFormErrors {
  contract?: string;
  fromLedger?: string;
  maxPages?: string;
}

export interface ReplayFormResult {
  errors: ReplayFormErrors;
  input?: IndexerReplayInput;
}

/**
 * Client-side validation for the bounded indexer replay form. The API remains
 * authoritative; this only stops obviously invalid requests and makes the
 * constraints visible before confirmation.
 */
export function parseReplayInput(
  values: ReplayFormValues,
  configuredContracts: readonly string[] = [],
): ReplayFormResult {
  const errors: ReplayFormErrors = {};
  const contract = values.contract.trim();
  if (!contract) {
    errors.contract = "Select a contract to replay.";
  } else if (
    configuredContracts.length > 0 &&
    !configuredContracts.includes(contract)
  ) {
    errors.contract = `Contract must be one of: ${configuredContracts.join(", ")}.`;
  }

  let fromLedger: number | undefined;
  const rawFromLedger = values.fromLedger.trim();
  if (rawFromLedger) {
    if (!/^\d+$/.test(rawFromLedger)) {
      errors.fromLedger = "From ledger must be a non-negative integer.";
    } else {
      const parsed = Number(rawFromLedger);
      if (!Number.isSafeInteger(parsed)) {
        errors.fromLedger = "From ledger must be a non-negative integer.";
      } else {
        fromLedger = parsed;
      }
    }
  }

  let maxPages = 10;
  const rawMaxPages = values.maxPages.trim();
  if (!/^\d+$/.test(rawMaxPages)) {
    errors.maxPages = "Max pages must be an integer between 1 and 50.";
  } else {
    const parsed = Number(rawMaxPages);
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 50) {
      errors.maxPages = "Max pages must be an integer between 1 and 50.";
    } else {
      maxPages = parsed;
    }
  }

  if (Object.keys(errors).length > 0) {
    return { errors };
  }
  const input: IndexerReplayInput = { contract, maxPages };
  if (fromLedger !== undefined) input.fromLedger = fromLedger;
  return { errors, input };
}

export interface ReconciliationFilterValues {
  merchantId: string;
  token: string;
}

export interface ReconciliationFilterResult {
  errors: { token?: string };
  query: { merchantId?: string; token?: string };
}

export function parseReconciliationFilters(
  values: ReconciliationFilterValues,
): ReconciliationFilterResult {
  const errors: { token?: string } = {};
  const merchantId = values.merchantId.trim();
  const token = values.token.trim();
  if (token && token !== "native" && !TOKEN_PATTERN.test(token)) {
    errors.token = "Token must be a contract id (C…) or native.";
  }
  const query: { merchantId?: string; token?: string } = {};
  if (merchantId) query.merchantId = merchantId;
  if (token && !errors.token) query.token = token;
  return { errors, query };
}

/** Failed or parked automatic batches that an operator can retry. */
export function isRetryableBatch(item: SettlementAutomationRecord): boolean {
  if (item.status === "EXECUTED" || item.status === "CANCELLED") return false;
  return (
    item.status === "FAILED" ||
    Boolean(item.terminalAt) ||
    Boolean(item.lastError) ||
    item.attempts > 0 ||
    Boolean(item.nextAttemptAt)
  );
}

export interface InvariantFlag {
  key: string;
  label: string;
  value: number;
  failed: boolean;
}

export function settlementInvariantFlags(
  invariants: SettlementReconciliationInvariants,
): InvariantFlag[] {
  const flags: Array<[string, string, number]> = [
    ["settledWithoutTx", "Settled payments without tx", invariants.settledWithoutTx],
    [
      "paidInvoicesWithoutPayment",
      "Paid invoices without payment",
      invariants.paidInvoicesWithoutPayment,
    ],
    ["executedWithoutTx", "Executed windows without tx", invariants.executedWithoutTx],
    ["unallocatedPayments", "Unallocated payments", invariants.unallocatedPayments],
    [
      "windowTotalMismatch",
      "Window total mismatches",
      invariants.windowTotalMismatch.length,
    ],
  ];
  return flags.map(([key, label, value]) => ({
    key,
    label,
    value,
    failed: value > 0,
  }));
}

export function consistencyInvariantFlags(
  invariants: ConsistencyReport["invariants"],
): InvariantFlag[] {
  const flags: Array<[string, string, number]> = [
    [
      "settledWithoutContractLink",
      "Settled payments without contract link",
      invariants.settledWithoutContractLink,
    ],
    [
      "paidInvoicesWithoutPayment",
      "Paid invoices without payment",
      invariants.paidInvoicesWithoutPayment,
    ],
    [
      "executedWindowsWithoutTx",
      "Executed windows without tx",
      invariants.executedWindowsWithoutTx,
    ],
    ["unknownEvents", "Unknown events", invariants.unknownEvents],
  ];
  return flags.map(([key, label, value]) => ({
    key,
    label,
    value,
    failed: value > 0,
  }));
}

export function failingFlags(flags: InvariantFlag[]): InvariantFlag[] {
  return flags.filter((flag) => flag.failed);
}
