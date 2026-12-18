import { rpc } from "@stellar/stellar-sdk";

export interface RpcCallOptions {
  signal?: AbortSignal;
  /** Per-attempt timeout override in milliseconds. */
  timeoutMs?: number;
  /** Maximum attempts for this call (1 disables retries). */
  maxAttempts?: number;
}

export interface RpcClientOptions {
  timeoutMs?: number;
  maxAttempts?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  circuitFailureThreshold?: number;
  circuitCooldownMs?: number;
  retryJitter?: () => number;
  fetch?: typeof fetch;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
}

export interface ResilientRpcClientConfig extends RpcClientOptions {
  rpcUrl?: string;
  rpcUrls?: string[];
}

export type RpcCircuitState = "closed" | "open" | "half-open";
export type RpcHealthStatus = "up" | "degraded" | "down";

export interface RpcEndpointHealth {
  url: string;
  state: RpcCircuitState;
  healthy: boolean;
  failures: number;
  successes: number;
  totalFailures: number;
  lastError?: string;
  lastSuccessAt?: number;
  lastFailureAt?: number;
  nextRetryAt?: number;
}

export interface RpcHealthReport {
  status: RpcHealthStatus;
  totalEndpoints: number;
  healthyEndpoints: number;
  openEndpoints: number;
  endpoints: RpcEndpointHealth[];
  lastEndpoint: string | null;
  lastError?: string;
}

export class RpcError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message);
    this.name = new.target.name;
    if (options && "cause" in options) {
      (this as { cause?: unknown }).cause = options.cause;
    }
  }
}

export class RpcTimeoutError extends RpcError {
  readonly code = "RPC_TIMEOUT";
}

export class RpcAbortError extends RpcError {
  readonly code = "RPC_ABORTED";
}

export class RpcTransportError extends RpcError {
  readonly code = "RPC_TRANSPORT";
}

export class RpcHttpError extends RpcError {
  readonly code = "RPC_HTTP";
  readonly status: number;
  readonly statusText: string;
  readonly data: unknown;

  constructor(status: number, statusText: string, data: unknown) {
    super(`Soroban RPC HTTP ${status}${statusText ? ` ${statusText}` : ""}`);
    this.status = status;
    this.statusText = statusText;
    this.data = data;
  }
}

export class RpcJsonRpcError extends RpcError {
  readonly codeValue?: number;
  readonly data?: unknown;

  constructor(message: string, codeValue?: number, data?: unknown) {
    super(message);
    this.codeValue = codeValue;
    this.data = data;
  }
}

export interface RpcAttemptFailure {
  url: string;
  error: string;
}

export class RpcUnavailableError extends RpcError {
  readonly code = "RPC_UNAVAILABLE";
  readonly attempts: RpcAttemptFailure[];

  constructor(attempts: RpcAttemptFailure[], cause?: unknown) {
    const detail = attempts.map((attempt) => `${attempt.url}: ${attempt.error}`).join("; ");
    const fallback =
      detail.length > 0
        ? detail
        : cause instanceof Error
          ? sanitizeMessage(cause.message)
          : cause !== undefined
            ? sanitizeMessage(cause)
            : "";
    super(
      `all Soroban RPC endpoints failed after ${attempts.length} attempt(s)${fallback ? `: ${fallback}` : ""}`,
      { cause },
    );
    this.attempts = attempts;
  }
}

export class RpcSubmissionError extends RpcError {
  readonly code = "RPC_SUBMISSION_AMBIGUOUS";
  readonly ambiguous = true;
  readonly hash?: string;

  constructor(message: string, hash?: string, options?: { cause?: unknown }) {
    super(message, options);
    this.hash = hash;
  }
}

export function redactRpcUrl(raw: string): string {
  try {
    const parsed = new URL(raw);
    if (!parsed.username && !parsed.password && !parsed.search && !parsed.hash) return raw;
    parsed.username = parsed.username ? "***" : "";
    parsed.password = "";
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString().replace(/\/$/, raw.endsWith("/") ? "/" : "");
  } catch {
    return raw;
  }
}

function sanitizeMessage(value: unknown, maxLength = 300): string {
  const raw =
    value instanceof Error
      ? value.message
      : value && typeof value === "object" && "message" in value
        ? String((value as { message: unknown }).message)
        : String(value);
  const cleaned = raw
    .replace(/(https?:\/\/)([^\s/@]+)@/gi, "$1***@")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength - 1)}…` : cleaned;
}

function normalizeError(error: unknown): Error {
  if (error instanceof Error) return error;
  if (error && typeof error === "object") {
    const candidate = error as { message?: unknown; code?: unknown; data?: unknown };
    const message =
      typeof candidate.message === "string" && candidate.message.length > 0
        ? candidate.message
        : JSON.stringify(error);
    const code = typeof candidate.code === "number" ? candidate.code : undefined;
    return new RpcJsonRpcError(message, code, candidate.data);
  }
  return new Error(String(error));
}

function toAbortError(signal: AbortSignal): Error {
  const reason = signal.reason;
  if (reason instanceof RpcTimeoutError || reason instanceof RpcAbortError) return reason;
  if (reason instanceof Error && reason.name === "TimeoutError") {
    return new RpcTimeoutError(reason.message, { cause: reason });
  }
  return new RpcAbortError(
    reason instanceof Error && reason.message ? reason.message : "Soroban RPC request aborted",
    { cause: reason },
  );
}

function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(toAbortError(signal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(toAbortError(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(toAbortError(signal));
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(toAbortError(signal!));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function transactionHash(transaction: unknown): string | undefined {
  try {
    const candidate = transaction as {
      hash?: () => { toString: (encoding?: string) => string };
    };
    if (typeof candidate.hash === "function") return candidate.hash().toString("hex");
  } catch {
    // A transaction without a usable hash still gets the clear non-retry error.
  }
  return undefined;
}

class RpcEndpoint {
  readonly url: string;
  state: RpcCircuitState = "closed";
  failures = 0;
  successes = 0;
  totalFailures = 0;
  totalRequests = 0;
  lastError?: string;
  lastSuccessAt?: number;
  lastFailureAt?: number;
  nextRetryAt?: number;
  private halfOpenInFlight = false;

  constructor(url: string) {
    this.url = url;
  }

  tryAcquire(now: number): boolean {
    if (this.state === "open") {
      if (this.nextRetryAt !== undefined && now < this.nextRetryAt) return false;
      this.state = "half-open";
      this.halfOpenInFlight = false;
    }
    if (this.state === "half-open") {
      if (this.halfOpenInFlight) return false;
      this.halfOpenInFlight = true;
      return true;
    }
    return true;
  }

  releaseProbe(): void {
    if (this.state === "half-open") this.halfOpenInFlight = false;
  }

  recordSuccess(now: number): void {
    this.state = "closed";
    this.failures = 0;
    this.successes += 1;
    this.totalRequests += 1;
    this.lastSuccessAt = now;
    this.lastError = undefined;
    this.nextRetryAt = undefined;
    this.halfOpenInFlight = false;
  }

  recordFailure(
    now: number,
    error: unknown,
    threshold: number,
    cooldownMs: number,
  ): void {
    this.failures += 1;
    this.totalFailures += 1;
    this.totalRequests += 1;
    this.lastFailureAt = now;
    this.lastError = sanitizeMessage(error);
    this.halfOpenInFlight = false;
    if (this.state === "half-open" || this.failures >= Math.max(1, threshold)) {
      this.state = "open";
      this.nextRetryAt = now + Math.max(0, cooldownMs);
    }
  }

  snapshot(now: number): RpcEndpointHealth {
    const open = this.state === "open" && (this.nextRetryAt ?? 0) > now;
    return {
      url: redactRpcUrl(this.url),
      state: this.state,
      healthy: !open,
      failures: this.failures,
      successes: this.successes,
      totalFailures: this.totalFailures,
      lastError: this.lastError,
      lastSuccessAt: this.lastSuccessAt,
      lastFailureAt: this.lastFailureAt,
      nextRetryAt: this.state === "open" ? this.nextRetryAt : undefined,
    };
  }
}

interface RpcHttpResponse {
  data: unknown;
  status: number;
  statusText: string;
  headers?: Headers;
}

/**
 * Resilient Soroban RPC client.
 *
 * Every read/simulation call is bounded by an AbortSignal-backed timeout,
 * retried with bounded exponential backoff/jitter across endpoints, and
 * protected by a per-endpoint circuit breaker. `sendTransaction` is deliberately
 * single-shot: it is never retried, because an ambiguous timeout or 5xx after a
 * node accepted the transaction must not produce a duplicate submission.
 */
export class ResilientRpcClient {
  private readonly endpoints: RpcEndpoint[];
  private readonly timeoutMs: number;
  private readonly maxAttempts: number;
  private readonly backoffBaseMs: number;
  private readonly backoffMaxMs: number;
  private readonly circuitFailureThreshold: number;
  private readonly circuitCooldownMs: number;
  private readonly retryJitter: () => number;
  private readonly fetchImpl: typeof fetch;
  private readonly sleepImpl: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly now: () => number;
  private lastEndpointRaw: string | null = null;
  private lastErrorMessage: string | undefined;

  constructor(config: ResilientRpcClientConfig) {
    const urls = (config.rpcUrls?.length ? config.rpcUrls : config.rpcUrl ? [config.rpcUrl] : [])
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    const unique = [...new Set(urls)];
    if (unique.length === 0) {
      throw new Error("at least one Soroban RPC URL is required");
    }
    for (const url of unique) {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new Error(`invalid Soroban RPC URL: ${redactRpcUrl(url)}`);
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error(`Soroban RPC URL must use http or https: ${redactRpcUrl(url)}`);
      }
    }
    this.endpoints = unique.map((url) => new RpcEndpoint(url));
    this.timeoutMs = config.timeoutMs ?? 5_000;
    this.maxAttempts = Math.max(1, config.maxAttempts ?? 3);
    this.backoffBaseMs = Math.max(0, config.backoffBaseMs ?? 200);
    this.backoffMaxMs = Math.max(0, config.backoffMaxMs ?? 2_000);
    this.circuitFailureThreshold = Math.max(1, config.circuitFailureThreshold ?? 3);
    this.circuitCooldownMs = Math.max(0, config.circuitCooldownMs ?? 30_000);
    this.retryJitter = config.retryJitter ?? Math.random;
    const fetchFn = config.fetch ?? globalThis.fetch;
    if (typeof fetchFn !== "function") {
      throw new Error("global fetch is unavailable; pass options.fetch to ResilientRpcClient");
    }
    this.fetchImpl = fetchFn.bind(globalThis);
    this.sleepImpl = config.sleep ?? defaultSleep;
    this.now = config.now ?? (() => Date.now());
  }

  get rpcUrls(): readonly string[] {
    return this.endpoints.map((endpoint) => endpoint.url);
  }

  get url(): string {
    return this.endpoints[0]!.url;
  }

  get lastEndpoint(): string | null {
    return this.lastEndpointRaw ? redactRpcUrl(this.lastEndpointRaw) : null;
  }

  getEndpointHealth(): RpcEndpointHealth[] {
    const now = this.now();
    return this.endpoints.map((endpoint) => endpoint.snapshot(now));
  }

  getHealth(): RpcHealthReport {
    return this.buildHealthReport();
  }

  private buildHealthReport(
    statusOverride?: RpcHealthStatus,
    healthyCountOverride?: number,
  ): RpcHealthReport {
    const now = this.now();
    const endpoints = this.endpoints.map((endpoint) => endpoint.snapshot(now));
    const openEndpoints = endpoints.filter((endpoint) => !endpoint.healthy).length;
    const healthy = healthyCountOverride ?? endpoints.length - openEndpoints;
    const status =
      statusOverride ??
      (healthy === 0 ? "down" : openEndpoints > 0 ? "degraded" : "up");
    return {
      status,
      totalEndpoints: endpoints.length,
      healthyEndpoints: healthy,
      openEndpoints,
      endpoints,
      lastEndpoint: this.lastEndpoint,
      lastError: this.lastErrorMessage,
    };
  }

  private async fetchRpc(
    url: string,
    body: unknown,
    signal: AbortSignal,
  ): Promise<RpcHttpResponse> {
    const request = async (): Promise<RpcHttpResponse> => {
      let response: Response;
      try {
        response = await raceWithSignal(
          this.fetchImpl(url, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
            signal,
          }),
          signal,
        );
      } catch (error) {
        if (signal.aborted) throw toAbortError(signal);
        throw new RpcTransportError(`Soroban RPC transport error: ${sanitizeMessage(error)}`, {
          cause: error,
        });
      }

      let text: string;
      try {
        text = await raceWithSignal(response.text(), signal);
      } catch (error) {
        if (signal.aborted) throw toAbortError(signal);
        throw new RpcTransportError(`Soroban RPC response read failed: ${sanitizeMessage(error)}`, {
          cause: error,
        });
      }

      let data: unknown = text;
      try {
        data = JSON.parse(text);
      } catch {
        // Keep non-JSON bodies as text so HTTP errors remain diagnosable.
      }
      if (!response.ok) {
        throw new RpcHttpError(response.status, response.statusText ?? "", data);
      }
      return {
        data,
        status: response.status,
        statusText: response.statusText ?? "",
        headers: response.headers,
      };
    };
    return raceWithSignal(request(), signal);
  }

  private createServer(url: string, signal: AbortSignal): rpc.Server {
    const server = new rpc.Server(url, { allowHttp: url.startsWith("http://") });
    (server as unknown as {
      httpClient: { post: (requestUrl: string, requestBody: unknown) => Promise<RpcHttpResponse> };
    }).httpClient = {
      post: (requestUrl: string, requestBody: unknown) =>
        this.fetchRpc(requestUrl || url, requestBody, signal),
    };
    return server;
  }

  private createAttemptSignal(
    timeoutMs: number,
    external?: AbortSignal,
  ): {
    signal: AbortSignal;
    cleanup: () => void;
    timedOut: () => boolean;
    abortedExternally: () => boolean;
  } {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    let abortedExternally = false;
    const onAbort = () => {
      abortedExternally = true;
      if (!controller.signal.aborted) {
        const reason = external?.reason;
        controller.abort(
          reason instanceof RpcAbortError
            ? reason
            : new RpcAbortError(
                reason instanceof Error && reason.message
                  ? reason.message
                  : "Soroban RPC request aborted",
                { cause: reason },
              ),
        );
      }
    };
    if (external?.aborted) {
      onAbort();
    } else {
      external?.addEventListener("abort", onAbort, { once: true });
    }
    if (!abortedExternally && timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        if (!controller.signal.aborted) {
          controller.abort(
            new RpcTimeoutError(`Soroban RPC request timed out after ${timeoutMs}ms`),
          );
        }
      }, timeoutMs);
    }
    return {
      signal: controller.signal,
      cleanup: () => {
        if (timer !== undefined) clearTimeout(timer);
        external?.removeEventListener("abort", onAbort);
      },
      timedOut: () => timedOut,
      abortedExternally: () => abortedExternally || Boolean(external?.aborted),
    };
  }

  private acquireEndpoint(startIndex: number): RpcEndpoint | null {
    const count = this.endpoints.length;
    const now = this.now();
    for (let offset = 0; offset < count; offset += 1) {
      const endpoint = this.endpoints[(startIndex + offset) % count]!;
      if (endpoint.tryAcquire(now)) return endpoint;
    }
    return null;
  }

  private isTransient(error: Error): boolean {
    if (error instanceof RpcTimeoutError || error instanceof RpcTransportError) return true;
    if (error instanceof RpcHttpError) {
      return error.status === 429 || error.status >= 500;
    }
    if (error instanceof RpcJsonRpcError) {
      if (error.codeValue === -32603) return true;
      return /timeout|timed out|temporar|rate limit|too many requests|unavailable|busy/i.test(
        error.message,
      );
    }
    return /econnreset|econnrefused|etimedout|enotfound|socket hang up|network error/i.test(
      error.message,
    );
  }

  private resolveAttemptError(
    error: unknown,
    attempt: ReturnType<ResilientRpcClient["createAttemptSignal"]>,
    timeoutMs: number,
    external?: AbortSignal,
  ): Error {
    if (attempt.timedOut()) {
      return new RpcTimeoutError(`Soroban RPC request timed out after ${timeoutMs}ms`);
    }
    if (attempt.abortedExternally() && external) return toAbortError(external);
    return normalizeError(error);
  }

  private backoffDelay(nextAttempt: number): number {
    const raw = this.backoffBaseMs * 2 ** Math.max(0, nextAttempt - 1);
    const bounded = Math.min(this.backoffMaxMs, raw);
    const jitter = Math.min(1, Math.max(0, this.retryJitter()));
    const jittered = Math.floor(bounded * (0.5 + jitter * 0.5));
    return Math.min(this.backoffMaxMs, Math.max(0, jittered));
  }

  private async pause(ms: number, signal?: AbortSignal): Promise<void> {
    if (ms <= 0) return;
    if (signal?.aborted) throw toAbortError(signal);
    try {
      await raceWithSignal(this.sleepImpl(ms, signal), signal ?? new AbortController().signal);
    } catch (error) {
      if (signal?.aborted) throw toAbortError(signal);
      throw error;
    }
  }

  private async execute<T>(
    operation: (server: rpc.Server) => Promise<T>,
    options: RpcCallOptions | undefined,
  ): Promise<T> {
    const timeoutMs = options?.timeoutMs ?? this.timeoutMs;
    const external = options?.signal;
    if (external?.aborted) throw toAbortError(external);
    const requestedAttempts = Math.max(1, options?.maxAttempts ?? this.maxAttempts);
    const failures: RpcAttemptFailure[] = [];
    let lastError: Error | undefined;
    let startIndex = 0;

    for (let attempt = 0; attempt < requestedAttempts; attempt += 1) {
      if (external?.aborted) throw toAbortError(external);
      if (attempt > 0) {
        await this.pause(this.backoffDelay(attempt), external);
        if (external?.aborted) throw toAbortError(external);
      }

      const endpoint = this.acquireEndpoint(startIndex);
      if (!endpoint) {
        if (failures.length === 0) {
          throw new RpcUnavailableError(
            [],
            new Error("all Soroban RPC endpoints are circuit-open"),
          );
        }
        break;
      }

      const attemptSignal = this.createAttemptSignal(timeoutMs, external);
      try {
        const server = this.createServer(endpoint.url, attemptSignal.signal);
        const result = await raceWithSignal(operation(server), attemptSignal.signal);
        endpoint.recordSuccess(this.now());
        this.lastEndpointRaw = endpoint.url;
        this.lastErrorMessage = undefined;
        return result;
      } catch (error) {
        const normalized = this.resolveAttemptError(error, attemptSignal, timeoutMs, external);
        if (normalized instanceof RpcAbortError && attemptSignal.abortedExternally()) {
          endpoint.releaseProbe();
          throw normalized;
        }
        if (this.isTransient(normalized)) {
          endpoint.recordFailure(
            this.now(),
            normalized,
            this.circuitFailureThreshold,
            this.circuitCooldownMs,
          );
          this.lastErrorMessage = sanitizeMessage(normalized);
          lastError = normalized;
          failures.push({
            url: redactRpcUrl(endpoint.url),
            error: sanitizeMessage(normalized),
          });
          startIndex = (this.endpoints.indexOf(endpoint) + 1) % this.endpoints.length;
          continue;
        }
        // The endpoint answered; deterministic contract/RPC errors are not retried.
        endpoint.recordSuccess(this.now());
        this.lastEndpointRaw = endpoint.url;
        this.lastErrorMessage = sanitizeMessage(normalized);
        throw normalized;
      } finally {
        attemptSignal.cleanup();
      }
    }

    const unavailable = new RpcUnavailableError(failures, lastError);
    this.lastErrorMessage = sanitizeMessage(unavailable);
    throw unavailable;
  }

  async getLatestLedger(
    options?: RpcCallOptions,
  ): Promise<Awaited<ReturnType<rpc.Server["getLatestLedger"]>>> {
    return this.execute((server) => server.getLatestLedger(), options);
  }

  async getAccount(
    address: string,
    options?: RpcCallOptions,
  ): Promise<Awaited<ReturnType<rpc.Server["getAccount"]>>> {
    return this.execute((server) => server.getAccount(address), options);
  }

  async getTransaction(
    hash: string,
    options?: RpcCallOptions,
  ): Promise<Awaited<ReturnType<rpc.Server["getTransaction"]>>> {
    return this.execute((server) => server.getTransaction(hash), options);
  }

  async getEvents(
    request: Parameters<rpc.Server["getEvents"]>[0],
    options?: RpcCallOptions,
  ): Promise<Awaited<ReturnType<rpc.Server["getEvents"]>>> {
    return this.execute((server) => server.getEvents(request), options);
  }

  async getNetwork(
    options?: RpcCallOptions,
  ): Promise<Awaited<ReturnType<rpc.Server["getNetwork"]>>> {
    return this.execute((server) => server.getNetwork(), options);
  }

  async getNodeHealth(
    options?: RpcCallOptions,
  ): Promise<Awaited<ReturnType<rpc.Server["getHealth"]>>> {
    return this.execute((server) => server.getHealth(), options);
  }

  async simulateTransaction(
    tx: Parameters<rpc.Server["simulateTransaction"]>[0],
    addlResources?: Parameters<rpc.Server["simulateTransaction"]>[1],
    authMode?: Parameters<rpc.Server["simulateTransaction"]>[2],
    useUpgradedAuth?: Parameters<rpc.Server["simulateTransaction"]>[3],
    options?: RpcCallOptions,
  ): Promise<Awaited<ReturnType<rpc.Server["simulateTransaction"]>>> {
    return this.execute(
      (server) => server.simulateTransaction(tx, addlResources, authMode, useUpgradedAuth),
      options,
    );
  }

  async prepareTransaction(
    tx: Parameters<rpc.Server["prepareTransaction"]>[0],
    options?: RpcCallOptions,
  ): Promise<Awaited<ReturnType<rpc.Server["prepareTransaction"]>>> {
    return this.execute((server) => server.prepareTransaction(tx), options);
  }

  /**
   * Single-shot submission. Failures after the request may have reached a node
   * throw `RpcSubmissionError` and are never retried on the same or another
   * endpoint, so a signed transaction cannot be duplicated.
   */
  async sendTransaction(
    transaction: Parameters<rpc.Server["sendTransaction"]>[0],
    options?: RpcCallOptions,
  ): Promise<Awaited<ReturnType<rpc.Server["sendTransaction"]>>> {
    const timeoutMs = options?.timeoutMs ?? this.timeoutMs;
    const external = options?.signal;
    const hash = transactionHash(transaction);
    if (external?.aborted) throw toAbortError(external);
    const endpoint = this.acquireEndpoint(0);
    if (!endpoint) {
      throw new RpcSubmissionError(
        "all Soroban RPC endpoints are circuit-open; transaction was not submitted",
        hash,
      );
    }
    const attemptSignal = this.createAttemptSignal(timeoutMs, external);
    try {
      const server = this.createServer(endpoint.url, attemptSignal.signal);
      const result = await raceWithSignal(server.sendTransaction(transaction), attemptSignal.signal);
      endpoint.recordSuccess(this.now());
      this.lastEndpointRaw = endpoint.url;
      this.lastErrorMessage = undefined;
      return result;
    } catch (error) {
      const normalized = this.resolveAttemptError(error, attemptSignal, timeoutMs, external);
      if (normalized instanceof RpcAbortError && attemptSignal.abortedExternally()) {
        endpoint.releaseProbe();
        throw normalized;
      }
      if (this.isTransient(normalized)) {
        endpoint.recordFailure(
          this.now(),
          normalized,
          this.circuitFailureThreshold,
          this.circuitCooldownMs,
        );
        this.lastErrorMessage = sanitizeMessage(normalized);
        throw new RpcSubmissionError(
          `transaction submission outcome is unknown (${sanitizeMessage(normalized)}); sendTransaction was not retried to avoid duplicate submission`,
          hash,
          { cause: normalized },
        );
      }
      endpoint.recordSuccess(this.now());
      this.lastEndpointRaw = endpoint.url;
      this.lastErrorMessage = sanitizeMessage(normalized);
      throw normalized;
    } finally {
      attemptSignal.cleanup();
    }
  }

  /**
   * Probes every endpoint concurrently with one bounded deadline. Underlying
   * fetches receive an abort signal and the timer is always cleared.
   */
  async checkHealth(timeoutMs = 3_000, signal?: AbortSignal): Promise<RpcHealthReport> {
    const controller = new AbortController();
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    const onAbort = () => {
      if (!controller.signal.aborted) {
        const reason = signal?.reason;
        controller.abort(
          reason instanceof Error ? reason : new RpcAbortError("Soroban RPC health probe aborted"),
        );
      }
    };
    if (signal?.aborted) {
      onAbort();
    } else {
      signal?.addEventListener("abort", onAbort, { once: true });
      timeoutHandle = setTimeout(() => {
        timedOut = true;
        if (!controller.signal.aborted) {
          controller.abort(
            new RpcTimeoutError(`Soroban RPC health probe timed out after ${timeoutMs}ms`),
          );
        }
      }, Math.max(1, timeoutMs));
    }

    try {
      const results = await Promise.all(
        this.endpoints.map(async (endpoint) => {
          try {
            const server = this.createServer(endpoint.url, controller.signal);
            await raceWithSignal(server.getNetwork(), controller.signal);
            endpoint.recordSuccess(this.now());
            this.lastEndpointRaw = endpoint.url;
            return { url: redactRpcUrl(endpoint.url), ok: true, error: undefined as string | undefined };
          } catch (error) {
            const normalized = controller.signal.aborted
              ? toAbortError(controller.signal)
              : normalizeError(error);
            if (controller.signal.aborted && !timedOut) {
              endpoint.releaseProbe();
              return { url: redactRpcUrl(endpoint.url), ok: false, error: sanitizeMessage(normalized) };
            }
            if (this.isTransient(normalized)) {
              endpoint.recordFailure(
                this.now(),
                normalized,
                this.circuitFailureThreshold,
                this.circuitCooldownMs,
              );
            } else {
              endpoint.recordSuccess(this.now());
            }
            return { url: redactRpcUrl(endpoint.url), ok: false, error: sanitizeMessage(normalized) };
          }
        }),
      );
      const healthyCount = results.filter((result) => result.ok).length;
      const status: RpcHealthStatus =
        healthyCount === this.endpoints.length
          ? "up"
          : healthyCount > 0
            ? "degraded"
            : "down";
      this.lastErrorMessage =
        healthyCount === results.length
          ? undefined
          : results
              .filter((result) => !result.ok)
              .map((result) => `${result.url}: ${result.error ?? "probe failed"}`)
              .join("; ");
      return this.buildHealthReport(status, healthyCount);
    } finally {
      if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
      signal?.removeEventListener("abort", onAbort);
    }
  }
}
