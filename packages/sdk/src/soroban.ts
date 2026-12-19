/**
 * Soroban gateway: builds contract invocations, submits signed transactions and
 * reads contract state through simulation. No transaction is ever simulated as
 * if it succeeded — `submit` returns exactly what the network reported.
 */
import {
  Address,
  BASE_FEE,
  Contract,
  Transaction,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import type { ContractIds, ContractName } from "@wpay/config";
import { requireContract } from "@wpay/config";
import {
  ResilientRpcClient,
  RpcAbortError,
  RpcTimeoutError,
  type RpcCallOptions,
  type RpcClientOptions,
  type RpcEndpointHealth,
  type RpcHealthReport,
} from "./rpc";

export type {
  RpcCallOptions,
  RpcClientOptions,
  RpcEndpointHealth,
  RpcHealthReport,
} from "./rpc";

export interface SorobanGatewayConfig extends RpcClientOptions {
  rpcUrl?: string;
  rpcUrls?: string[];
  fallbackRpcUrls?: string[];
  networkPassphrase: string;
  contracts: ContractIds;
  /** Nested client options; takes precedence over flat options above. */
  rpc?: RpcClientOptions;
}

export interface InvocationRequest {
  contract: ContractName;
  method: string;
  args?: xdr.ScVal[];
  source: string;
  fee?: string;
  timeoutSecs?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface SubmitResult {
  hash: string;
  status: string;
  latestLedger?: number;
}

export type TransactionOutcome =
  | { status: "SUCCESS"; hash: string; ledger: number; returnValue: unknown }
  | { status: "FAILED"; hash: string; ledger?: number; error?: string }
  | { status: "NOT_FOUND"; hash: string };

export class SorobanSimulationError extends Error {
  constructor(readonly simulationError: string) {
    super(`simulation failed: ${simulationError}`);
    this.name = "SorobanSimulationError";
  }
}

export interface AwaitTransactionOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Delay between getTransaction polls. Defaults to 1000ms. */
  pollIntervalMs?: number;
}

const CANCELLED = Symbol("cancelled");

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | typeof CANCELLED> {
  if (signal.aborted) return Promise.resolve(CANCELLED);
  return new Promise<T | typeof CANCELLED>((resolve, reject) => {
    const onAbort = () => resolve(CANCELLED);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        if (signal.aborted) resolve(CANCELLED);
        else reject(error);
      },
    );
  });
}

function sleepUntil(ms: number, signal: AbortSignal): Promise<boolean> {
  if (ms <= 0) return Promise.resolve(!signal.aborted);
  if (signal.aborted) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function isAbortSignal(value: unknown): value is AbortSignal {
  return (
    typeof value === "object" &&
    value !== null &&
    "aborted" in value &&
    typeof (value as AbortSignal).addEventListener === "function"
  );
}

function normalizeAwaitOptions(
  timeoutMsOrOptions: number | AwaitTransactionOptions = 30_000,
  maybeOptions?: AwaitTransactionOptions | AbortSignal,
): Required<Pick<AwaitTransactionOptions, "timeoutMs" | "pollIntervalMs">> & {
  signal?: AbortSignal;
} {
  if (typeof timeoutMsOrOptions === "number") {
    if (isAbortSignal(maybeOptions)) {
      return { timeoutMs: timeoutMsOrOptions, pollIntervalMs: 1_000, signal: maybeOptions };
    }
    const extra = maybeOptions;
    return {
      timeoutMs: extra?.timeoutMs ?? timeoutMsOrOptions,
      pollIntervalMs: extra?.pollIntervalMs ?? 1_000,
      signal: extra?.signal,
    };
  }
  const maybeSignal = isAbortSignal(maybeOptions) ? maybeOptions : maybeOptions?.signal;
  return {
    timeoutMs: timeoutMsOrOptions.timeoutMs ?? 30_000,
    pollIntervalMs: timeoutMsOrOptions.pollIntervalMs ?? 1_000,
    signal: timeoutMsOrOptions.signal ?? maybeSignal,
  };
}

export class SorobanGateway {
  readonly server: ResilientRpcClient;
  readonly networkPassphrase: string;
  private readonly contracts: ContractIds;

  constructor(config: SorobanGatewayConfig) {
    const {
      rpcUrl,
      rpcUrls,
      fallbackRpcUrls,
      rpc: nestedRpc,
      networkPassphrase,
      contracts,
      ...flatRpc
    } = config;
    this.networkPassphrase = networkPassphrase;
    this.contracts = contracts;
    const urls = [
      ...(rpcUrls?.length ? rpcUrls : rpcUrl ? [rpcUrl] : []),
      ...(fallbackRpcUrls ?? []),
    ];
    this.server = new ResilientRpcClient({
      rpcUrls: urls,
      ...flatRpc,
      ...nestedRpc,
    });
  }

  get url(): string {
    return this.server.url;
  }

  get rpcUrls(): readonly string[] {
    return this.server.rpcUrls;
  }

  get lastEndpointUsed(): string | null {
    return this.server.lastEndpoint;
  }

  getEndpointHealth(): RpcEndpointHealth[] {
    return this.server.getEndpointHealth();
  }

  getHealth(): RpcHealthReport {
    return this.server.getHealth();
  }

  checkHealth(timeoutMs = 3_000, signal?: AbortSignal): Promise<RpcHealthReport> {
    return this.server.checkHealth(timeoutMs, signal);
  }

  contractId(name: ContractName): string {
    return requireContract(this.contracts, name);
  }

  hasContract(name: ContractName): boolean {
    return Boolean(this.contracts[name]);
  }

  contract(name: ContractName): Contract {
    return new Contract(this.contractId(name));
  }

  /** Builds (but does not simulate) an invocation with the source account's seq. */
  async buildInvocation(request: InvocationRequest): Promise<Transaction> {
    const options: RpcCallOptions = {
      signal: request.signal,
      timeoutMs: request.timeoutMs,
    };
    const account = await this.server.getAccount(request.source, options);
    return new TransactionBuilder(account, {
      fee: request.fee ?? BASE_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(this.contract(request.contract).call(request.method, ...(request.args ?? [])))
      .setTimeout(request.timeoutSecs ?? 60)
      .build();
  }

  /** Builds and simulates, returning a transaction ready for signature. */
  async prepareInvocation(request: InvocationRequest): Promise<Transaction> {
    const transaction = await this.buildInvocation(request);
    const prepared = await this.server.prepareTransaction(transaction, {
      signal: request.signal,
      timeoutMs: request.timeoutMs,
    });
    return prepared as Transaction;
  }

  async submit(signedXdr: string, options?: RpcCallOptions): Promise<SubmitResult> {
    const transaction = TransactionBuilder.fromXDR(signedXdr, this.networkPassphrase) as Transaction;
    const response = await this.server.sendTransaction(transaction, options);
    if (response.status === "ERROR") {
      throw new Error(`transaction rejected: ${JSON.stringify(response.errorResult ?? response.status)}`);
    }
    return {
      hash: response.hash,
      status: response.status,
      latestLedger: response.latestLedger,
    };
  }

  /** Polls until the transaction is final, or the timeout/abort elapses. */
  async awaitTransaction(
    hash: string,
    timeoutMsOrOptions: number | AwaitTransactionOptions = 30_000,
    maybeOptions?: AwaitTransactionOptions | AbortSignal,
  ): Promise<TransactionOutcome> {
    const options = normalizeAwaitOptions(timeoutMsOrOptions, maybeOptions);
    const external = options.signal;
    if (external?.aborted) return { status: "NOT_FOUND", hash };

    const controller = new AbortController();
    const onExternalAbort = () => {
      if (!controller.signal.aborted) {
        controller.abort(new RpcAbortError("awaitTransaction aborted", { cause: external?.reason }));
      }
    };
    if (external) {
      if (external.aborted) onExternalAbort();
      else external.addEventListener("abort", onExternalAbort, { once: true });
    }
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    const deadline = Date.now() + Math.max(0, options.timeoutMs);
    if (options.timeoutMs <= Number.MAX_SAFE_INTEGER) {
      deadlineTimer = setTimeout(() => {
        if (!controller.signal.aborted) {
          controller.abort(
            new RpcTimeoutError(`awaitTransaction timed out after ${options.timeoutMs}ms`),
          );
        }
      }, Math.max(0, options.timeoutMs));
    }

    try {
      while (Date.now() < deadline && !controller.signal.aborted) {
        const response = await raceWithAbort(
          this.server.getTransaction(hash, { signal: controller.signal }),
          controller.signal,
        );
        if (response === CANCELLED || controller.signal.aborted) break;
        if (response.status === rpc.Api.GetTransactionStatus.SUCCESS) {
          return {
            status: "SUCCESS",
            hash,
            ledger: response.ledger,
            returnValue: response.returnValue ? scValToNative(response.returnValue) : undefined,
          };
        }
        if (response.status === rpc.Api.GetTransactionStatus.FAILED) {
          return { status: "FAILED", hash, ledger: response.ledger };
        }
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        const slept = await sleepUntil(Math.min(options.pollIntervalMs, remaining), controller.signal);
        if (!slept) break;
      }
      return { status: "NOT_FOUND", hash };
    } finally {
      if (deadlineTimer !== undefined) clearTimeout(deadlineTimer);
      external?.removeEventListener("abort", onExternalAbort);
    }
  }

  /** Simulates a read-only call and decodes its return value. */
  async read<T>(request: Omit<InvocationRequest, "fee">): Promise<T> {
    const transaction = await this.buildInvocation(request);
    const simulation = await this.server.simulateTransaction(transaction, undefined, undefined, undefined, {
      signal: request.signal,
      timeoutMs: request.timeoutMs,
    });
    if (rpc.Api.isSimulationError(simulation)) {
      throw new SorobanSimulationError(simulation.error);
    }
    if (!simulation.result) {
      throw new Error("simulation returned no value");
    }
    return scValToNative(simulation.result.retval) as T;
  }
}

/** Computes the network transaction hash for a signed envelope. */
export function transactionHashFromXdr(signedXdr: string, networkPassphrase: string): string {
  return TransactionBuilder.fromXDR(signedXdr, networkPassphrase).hash().toString("hex");
}

/** ScVal constructors, kept in one place so argument types stay consistent. */
export const scv = {
  address: (value: string): xdr.ScVal => new Address(value).toScVal(),
  i128: (value: bigint | string): xdr.ScVal => nativeToScVal(BigInt(value), { type: "i128" }),
  u64: (value: bigint | string | number): xdr.ScVal => nativeToScVal(BigInt(value), { type: "u64" }),
  u32: (value: number): xdr.ScVal => nativeToScVal(value, { type: "u32" }),
  symbol: (value: string): xdr.ScVal => nativeToScVal(value, { type: "symbol" }),
  string: (value: string): xdr.ScVal => nativeToScVal(value, { type: "string" }),
  bool: (value: boolean): xdr.ScVal => nativeToScVal(value),
  optionU32: (value: number | null): xdr.ScVal =>
    value === null ? xdr.ScVal.scvVoid() : nativeToScVal(value, { type: "u32" }),
  bytes32: (hex: string): xdr.ScVal => {
    const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
    if (!/^[0-9a-fA-F]{64}$/.test(clean)) throw new Error("bytes32 must be 32 hex-encoded bytes");
    return nativeToScVal(Buffer.from(clean, "hex"), { type: "bytes" });
  },
  none: (): xdr.ScVal => xdr.ScVal.scvVoid(),
};
