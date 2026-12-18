import { randomBytes } from "node:crypto";
import { Account, Keypair, Operation, StrKey, TransactionBuilder } from "@stellar/stellar-sdk";
import type { WalletSigner } from "@wpay/sdk";
import { describe, expect, it, vi } from "vitest";
import {
  SETTLEMENT_OPERATOR_METHODS,
  SigningPolicyError,
  withSigningPolicy,
  type SigningDecision,
} from "./operator-signer";

const PASSPHRASE = "Test SDF Network ; September 2015";
const operator = Keypair.random();
const settlementManager = StrKey.encodeContract(randomBytes(32));
const otherContract = StrKey.encodeContract(randomBytes(32));
const policy = { contracts: [settlementManager], methods: SETTLEMENT_OPERATOR_METHODS };

function build(operations: ReturnType<typeof Operation.invokeContractFunction>[], source = operator.publicKey()): string {
  const builder = new TransactionBuilder(new Account(source, "1"), { fee: "100", networkPassphrase: PASSPHRASE });
  for (const operation of operations) builder.addOperation(operation);
  return builder.setTimeout(30).build().toXDR();
}

const call = (contract: string, method: string) =>
  Operation.invokeContractFunction({ contract, function: method, args: [] });

function fakeSigner(): WalletSigner & { signTransaction: ReturnType<typeof vi.fn> } {
  return {
    publicKey: operator.publicKey(),
    signTransaction: vi.fn(async (xdr: string) => ({ signedTxXdr: `signed:${xdr.length}` })),
  };
}

async function denied(signer: WalletSigner, xdr: string): Promise<SigningPolicyError> {
  const error = await signer.signTransaction(xdr, { networkPassphrase: PASSPHRASE }).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(SigningPolicyError);
  return error as SigningPolicyError;
}

describe("withSigningPolicy", () => {
  it("signs an allowed settlement call and reports the decision", async () => {
    const inner = fakeSigner();
    const audit = vi.fn();
    const signer = withSigningPolicy(inner, policy, audit);
    const result = await signer.signTransaction(build([call(settlementManager, "execute")]), {
      networkPassphrase: PASSPHRASE,
    });
    expect(result.signedTxXdr).toMatch(/^signed:/);
    expect(inner.signTransaction).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledWith({ allowed: true, contract: settlementManager, method: "execute" });
    expect(signer.publicKey).toBe(operator.publicKey());
  });

  it("allows every method the settlement executor uses", async () => {
    const signer = withSigningPolicy(fakeSigner(), policy);
    for (const method of ["open_window", "add_entry", "close_window", "execute"]) {
      await expect(
        signer.signTransaction(build([call(settlementManager, method)]), { networkPassphrase: PASSPHRASE }),
      ).resolves.toBeDefined();
    }
  });

  it("refuses another contract or another method without calling the key", async () => {
    const inner = fakeSigner();
    const signer = withSigningPolicy(inner, policy);
    expect((await denied(signer, build([call(otherContract, "execute")]))).reason).toBe("contract is not allowed");
    expect((await denied(signer, build([call(settlementManager, "cancel")]))).reason).toBe("method is not allowed");
    expect(inner.signTransaction).not.toHaveBeenCalled();
  });

  it("refuses foreign sources, extra operations and non-invocations", async () => {
    const inner = fakeSigner();
    const signer = withSigningPolicy(inner, policy);
    const foreign = Keypair.random().publicKey();
    expect((await denied(signer, build([call(settlementManager, "execute")], foreign))).reason).toMatch(/source/);
    expect(
      (await denied(signer, build([call(settlementManager, "execute"), call(settlementManager, "execute")]))).reason,
    ).toMatch(/exactly one/);
    const payment = new TransactionBuilder(new Account(operator.publicKey(), "1"), {
      fee: "100",
      networkPassphrase: PASSPHRASE,
    })
      .addOperation(Operation.bumpSequence({ bumpTo: "2" }))
      .setTimeout(30)
      .build()
      .toXDR();
    expect((await denied(signer, payment)).reason).toMatch(/not a contract invocation/);
    expect((await denied(signer, "not-xdr")).reason).toMatch(/not a transaction envelope/);
    expect(inner.signTransaction).not.toHaveBeenCalled();
  });

  it("denies everything when no settlement contract is configured", async () => {
    const signer = withSigningPolicy(fakeSigner(), { contracts: [], methods: SETTLEMENT_OPERATOR_METHODS });
    await denied(signer, build([call(settlementManager, "execute")]));
  });

  it("surfaces signer failures and keeps secrets and payloads out of denial messages", async () => {
    const inner = fakeSigner();
    inner.signTransaction.mockRejectedValueOnce(new Error("signer unavailable"));
    const signer = withSigningPolicy(inner, policy);
    await expect(
      signer.signTransaction(build([call(settlementManager, "execute")]), { networkPassphrase: PASSPHRASE }),
    ).rejects.toThrow("signer unavailable");

    const xdr = build([call(otherContract, "execute")]);
    const decisions: SigningDecision[] = [];
    const audited = withSigningPolicy(fakeSigner(), policy, (decision) => decisions.push(decision));
    const error = await denied(audited, xdr);
    for (const text of [error.message, JSON.stringify(decisions)]) {
      expect(text).not.toContain(xdr);
      expect(text).not.toContain(operator.secret());
    }
  });
});
