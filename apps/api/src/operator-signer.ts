import { Address, TransactionBuilder } from "@stellar/stellar-sdk";
import type { WalletSigner } from "@wpay/sdk";

/**
 * What the automated operator key may sign. The key is only ever used for the
 * settlement manager, so a request for anything else (another contract, another
 * method, a payment, a fee-bump, a transaction for a different source account)
 * is refused before the key is touched.
 */
export interface SigningPolicy {
  /** Contract ids (C...) the signer may invoke. */
  contracts: readonly string[];
  /** Contract method names the signer may call. */
  methods: readonly string[];
}

/** Methods `SettlementExecutor` calls with the operator key (see `calls` in @wpay/sdk). */
export const SETTLEMENT_OPERATOR_METHODS = ["open_window", "add_entry", "close_window", "execute"] as const;

export type SigningDecision =
  | { allowed: true; contract: string; method: string }
  | { allowed: false; reason: string };

/** Safe to show to callers and in logs: it never contains the payload or key material. */
export class SigningPolicyError extends Error {
  constructor(readonly reason: string) {
    super(`signing request denied by policy: ${reason}`);
    this.name = "SigningPolicyError";
  }
}

export function evaluateSigningRequest(
  xdr: string,
  networkPassphrase: string,
  signerPublicKey: string,
  policy: SigningPolicy,
): SigningDecision {
  let transaction;
  try {
    transaction = TransactionBuilder.fromXDR(xdr, networkPassphrase);
  } catch {
    return { allowed: false, reason: "payload is not a transaction envelope" };
  }
  if ("innerTransaction" in transaction) return { allowed: false, reason: "fee-bump envelopes are not signed" };
  if (transaction.source !== signerPublicKey) return { allowed: false, reason: "source account is not the operator" };
  if (transaction.operations.length !== 1) return { allowed: false, reason: "exactly one operation is required" };

  const operation = transaction.operations[0]!;
  if (operation.type !== "invokeHostFunction") return { allowed: false, reason: "operation is not a contract invocation" };
  if (operation.source !== undefined && operation.source !== signerPublicKey) {
    return { allowed: false, reason: "operation source is not the operator" };
  }
  if (operation.func.switch().name !== "hostFunctionTypeInvokeContract") {
    return { allowed: false, reason: "host function is not a contract call" };
  }
  const invocation = operation.func.invokeContract();
  const contract = Address.fromScAddress(invocation.contractAddress()).toString();
  const method = invocation.functionName().toString();
  if (!policy.contracts.includes(contract)) return { allowed: false, reason: "contract is not allowed" };
  if (!policy.methods.includes(method)) return { allowed: false, reason: "method is not allowed" };
  return { allowed: true, contract, method };
}

/**
 * Wraps a signer so every request is checked against `policy` first. `audit`
 * receives each decision (contract and method only, never the payload).
 */
export function withSigningPolicy(
  inner: WalletSigner,
  policy: SigningPolicy,
  audit: (decision: SigningDecision) => void = () => undefined,
): WalletSigner {
  return {
    publicKey: inner.publicKey,
    async signTransaction(xdr, options) {
      const decision = evaluateSigningRequest(xdr, options.networkPassphrase, inner.publicKey, policy);
      audit(decision);
      if (!decision.allowed) throw new SigningPolicyError(decision.reason);
      return inner.signTransaction(xdr, options);
    },
  };
}
