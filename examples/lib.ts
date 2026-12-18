import { contractsFromEnv, type ContractName } from "@wpay/config";
import {
  ApiError,
  SorobanGateway,
  WPayApi,
  keypairSigner,
  transactionHashFromXdr,
  type AuthSession,
  type WalletSigner,
} from "@wpay/sdk";
import type { AssetRecord, InvoiceRecord, MerchantRecord, PublicInvoiceRecord } from "@wpay/types";
import { requireEnv, type ExampleConfig } from "./config";

export function createPublicApi(config: ExampleConfig): WPayApi {
  return new WPayApi({ baseUrl: config.apiPublicUrl });
}

export function signerFromSecret(secret: string, config: ExampleConfig): WalletSigner {
  return keypairSigner(secret, config.networkPassphrase);
}

export function merchantSignerFromEnv(
  config: ExampleConfig,
  env: NodeJS.ProcessEnv = process.env,
): WalletSigner {
  return signerFromSecret(requireEnv("WPAY_MERCHANT_SECRET", env), config);
}

export function payerSignerFromEnv(
  config: ExampleConfig,
  env: NodeJS.ProcessEnv = process.env,
): WalletSigner {
  return signerFromSecret(requireEnv("WPAY_PAYER_SECRET", env), config);
}

/** SEP-53/raw wallet challenge login; returns the session and sets the bearer token. */
export async function loginWithWallet(api: WPayApi, signer: WalletSigner): Promise<AuthSession> {
  if (!signer.signMessage) {
    throw new Error("this wallet signer does not implement signMessage");
  }
  const challenge = await api.auth.walletChallenge(signer.publicKey);
  const signed = await signer.signMessage(challenge.message);
  const session = await api.auth.walletVerify({
    address: signer.publicKey,
    nonce: challenge.nonce,
    signature: signed.signature,
  });
  api.setToken(session.accessToken);
  return session;
}

export function createGateway(config: ExampleConfig): SorobanGateway {
  return new SorobanGateway({
    rpcUrl: config.rpcUrl,
    networkPassphrase: config.networkPassphrase,
    contracts: contractsFromEnv(process.env),
  });
}

/** Friendbot funding is only used by non-production sandbox examples. */
export async function ensureFunded(
  config: ExampleConfig,
  gateway: SorobanGateway,
  publicKey: string,
): Promise<void> {
  try {
    await gateway.server.getAccount(publicKey);
    return;
  } catch {
    // account does not exist yet
  }
  if (config.target === "production" || !config.friendbotUrl) {
    throw new Error(
      `account ${publicKey} is not funded on ${config.network}; fund it before running the example`,
    );
  }
  console.log(`Funding ${publicKey} via ${config.network} Friendbot...`);
  const response = await fetch(
    `${config.friendbotUrl}/?addr=${encodeURIComponent(publicKey)}`,
  );
  if (!response.ok && response.status !== 400) {
    throw new Error(`Friendbot failed for ${publicKey}: HTTP ${response.status}`);
  }
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      await gateway.server.getAccount(publicKey);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }
  throw new Error(`account ${publicKey} was not funded in time`);
}

/** Reads `/v1/assets` and only allows a curated, verified SAC contract token. */
export async function resolveVerifiedAsset(api: WPayApi, code: string): Promise<AssetRecord> {
  const response = await api.assets.list({ code });
  const asset = response.items.find(
    (item) =>
      item.code?.toUpperCase() === code.toUpperCase() &&
      item.verified &&
      item.token.startsWith("C"),
  );
  if (!asset) {
    const available = response.items
      .map((item) => `${item.code ?? "unknown"}:${item.verified ? "verified" : "unverified"}`)
      .join(", ");
    throw new Error(
      `No verified Soroban asset for code ${code} on ${response.network}` +
        (available ? ` (found: ${available})` : ""),
    );
  }
  return asset;
}

export async function requireActiveMerchant(
  api: WPayApi,
  merchantId: string,
  ownerAddress: string,
): Promise<MerchantRecord> {
  const merchant = await api.merchants.get(merchantId);
  if (merchant.ownerAddress !== ownerAddress) {
    throw new Error(
      `merchant ${merchantId} is owned by ${merchant.ownerAddress}, not the wallet ${ownerAddress}`,
    );
  }
  if (!merchant.registryId) {
    throw new Error(
      `merchant ${merchantId} has no on-chain registryId. Run examples/bootstrap-merchant.ts or wait for the indexer to project the registry registration/approval.`,
    );
  }
  if (merchant.status !== "ACTIVE") {
    throw new Error(
      `merchant ${merchantId} is ${merchant.status}; an operator must approve the on-chain registration before payments can be created.`,
    );
  }
  return merchant;
}

/**
 * Signs the invoice payment intent once, derives the transaction hash, submits
 * it and confirms using the persisted hash. If the submit response is unknown
 * the confirmation retries with the same hash instead of building a new intent.
 */
export async function payInvoice(input: {
  api: WPayApi;
  config: ExampleConfig;
  invoice: PublicInvoiceRecord | InvoiceRecord;
  payer: WalletSigner;
}): Promise<InvoiceRecord> {
  const { api, config, invoice, payer } = input;
  const intent = await api.invoices.payIntent(invoice.number, payer.publicKey);
  const signed = await payer.signTransaction(intent.xdr, {
    networkPassphrase: intent.networkPassphrase,
  });
  const txHash = transactionHashFromXdr(signed.signedTxXdr, intent.networkPassphrase);
  console.log(`Signed transaction hash (persist before submitting): ${txHash}`);

  let result: { hash: string; status: string; ledger?: number } | undefined;
  try {
    result = await api.transactions.submit(signed.signedTxXdr);
  } catch (error) {
    if (error instanceof ApiError && error.statusCode < 500) throw error;
    console.warn(
      `Submission response was ambiguous (${error instanceof Error ? error.message : String(error)}). ` +
        "Will confirm using the persisted hash without re-signing.",
    );
  }
  if (result) {
    if (result.hash !== txHash) {
      throw new Error(`API reported hash ${result.hash}, expected ${txHash}`);
    }
    if (result.status === "FAILED") {
      throw new Error(`transaction ${txHash} failed on chain`);
    }
    if (result.status === "SUCCESS") {
      console.log(
        `Transaction confirmed on chain at ledger ${result.ledger ?? "unknown"}: ${config.explorerUrl}/tx/${txHash}`,
      );
    } else {
      console.warn(`Submission returned status ${result.status}; confirming by persisted hash.`);
    }
  }

  const retryable = (error: unknown): boolean => {
    if (error instanceof ApiError) {
      if (error.statusCode >= 500) return true;
      return error.statusCode === 400 && /NOT_FOUND/.test(error.message);
    }
    return true;
  };

  let lastError: unknown;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      return await api.invoices.confirmPayment(invoice.number, txHash);
    } catch (error) {
      lastError = error;
      if (!retryable(error)) throw error;
      console.warn(
        `Confirmation attempt ${attempt} failed (${error instanceof Error ? error.message : String(error)}); retrying with the same hash.`,
      );
    }
  }
  throw lastError;
}

type InvocationArgs = NonNullable<
  Parameters<SorobanGateway["prepareInvocation"]>[0]["args"]
>;

export async function invokeContract(input: {
  gateway: SorobanGateway;
  signer: WalletSigner;
  contract: ContractName;
  method: string;
  args: InvocationArgs;
}): Promise<unknown> {
  const { gateway, signer, contract, method, args } = input;
  const transaction = await gateway.prepareInvocation({
    contract,
    method,
    args,
    source: signer.publicKey,
  });
  const signed = await signer.signTransaction(transaction.toXDR(), {
    networkPassphrase: gateway.networkPassphrase,
  });
  const submitted = await gateway.submit(signed.signedTxXdr);
  const outcome = await gateway.awaitTransaction(submitted.hash, 90_000);
  if (outcome.status !== "SUCCESS") {
    throw new Error(`${contract}.${method} transaction ${submitted.hash} ended as ${outcome.status}`);
  }
  return outcome.returnValue;
}
