import { backoffDelayMs, sleep } from "@wpay/shared";
import type { ApiErrorBody, Page } from "@wpay/types";

export interface ApiErrorMeta {
  headers?: Record<string, string>;
  retryAfterMs?: number;
  requestId?: string;
}

export class ApiError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: unknown;
  /** Request correlation id from the error body or `x-request-id`. */
  readonly requestId?: string;
  /** Parsed `Retry-After` delay in milliseconds, when the response had one. */
  readonly retryAfterMs?: number;
  /** Response headers (lower-case keys), including `retry-after`. */
  readonly headers: Record<string, string>;

  constructor(body: ApiErrorBody, meta: ApiErrorMeta = {}) {
    super(body.message);
    this.name = "ApiError";
    this.statusCode = body.statusCode;
    this.code = body.code;
    this.details = body.details;
    this.requestId = body.requestId ?? meta.requestId;
    this.retryAfterMs = meta.retryAfterMs;
    this.headers = meta.headers ?? {};
  }
}

export type FetchLike = typeof fetch;
export type SleepLike = (ms: number) => Promise<void>;

/** Configurable retry policy for idempotent (or explicitly allowed) requests. */
export interface RetryPolicy {
  /** Number of retries after the first attempt. Defaults to 2 (0 disables retries). */
  maxRetries?: number;
  /** Base delay for exponential backoff in milliseconds. Defaults to 500. */
  baseDelayMs?: number;
  /** Upper bound for a single backoff delay in milliseconds. Defaults to 60000. */
  maxDelayMs?: number;
  /** Add up to 20% jitter via `backoffDelayMs`. Defaults to true. */
  jitter?: boolean;
  /**
   * HTTP methods that may be retried. Defaults to `["GET", "HEAD"]`. Add
   * `"PUT"` or `"DELETE"` explicitly when those endpoints are idempotent.
   */
  retryMethods?: string[];
  /** Retry network and per-attempt timeout failures. Defaults to true. */
  retryOnNetworkError?: boolean;
  /**
   * Status allowlist to retry. Defaults to 429 and every 5xx response. Set an
   * empty array to disable status retries.
   */
  retryStatuses?: number[];
  /** Honor `Retry-After` (seconds or HTTP date) on 429/503. Defaults to true. */
  respectRetryAfter?: boolean;
  /**
   * Do not retry when `Retry-After` is larger than this. The error is surfaced
   * with `ApiError.retryAfterMs` instead. Defaults to 60000.
   */
  maxRetryAfterMs?: number;
}

/** Metadata passed to the `onRetry` hook for every scheduled retry. */
export interface RetryInfo {
  /** 1-based number of the attempt that just failed. */
  attempt: number;
  maxRetries: number;
  delayMs: number;
  method: string;
  url: string;
  reason: "status" | "network" | "timeout";
  source: "retry-after" | "backoff";
  statusCode?: number;
  retryAfterMs?: number;
}

export interface ApiClientOptions {
  baseUrl: string;
  token?: string;
  apiKey?: string;
  fetchImpl?: FetchLike;
  /** Send the httpOnly refresh/CSRF cookies; defaults to `include`. */
  credentials?: RequestCredentials;
  /** Number of retries for retryable failures. Overrides `retryPolicy.maxRetries`. */
  maxRetries?: number;
  /** Timeout for each attempt in milliseconds. Defaults to 20000. */
  timeoutMs?: number;
  /**
   * Optional deadline for the whole request, including all retry delays.
   * When reached, the request fails with an AbortError marked as timeout.
   */
  totalTimeoutMs?: number;
  /** Retry policy; see `RetryPolicy`. */
  retryPolicy?: RetryPolicy;
  /** Injectable sleep used between retries (tests can supply a fake). */
  sleepImpl?: SleepLike;
  /** Optional hook called before each retry wait; useful for metrics/logs. */
  onRetry?: (info: RetryInfo) => void;
  /**
   * Called once when a request with a bearer token returns 401. Returning a
   * fresh access token retries the request; returning null surfaces the
   * original 401 error. Concurrent 401s share one in-flight call.
   */
  onUnauthorized?: () => Promise<string | null>;
}

type Query = Record<string, string | number | boolean | undefined | null>;

export interface RequestOptions {
  query?: Query;
  idempotencyKey?: string;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  /** Authentication attempts must not trigger the refresh-token handler. */
  skipAuthRefresh?: boolean;
}

interface ResolvedRetryPolicy {
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  jitter: boolean;
  retryMethods: Set<string>;
  retryOnNetworkError: boolean;
  retryStatuses?: Set<number>;
  respectRetryAfter: boolean;
  maxRetryAfterMs: number;
}

const DEFAULT_RETRY_POLICY: ResolvedRetryPolicy = {
  maxRetries: 2,
  baseDelayMs: 500,
  maxDelayMs: 60_000,
  jitter: true,
  retryMethods: new Set(["GET", "HEAD"]),
  retryOnNetworkError: true,
  retryStatuses: undefined,
  respectRetryAfter: true,
  maxRetryAfterMs: 60_000,
};

export class HttpClient {
  private token?: string;
  private apiKey?: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;
  private readonly credentials: RequestCredentials;
  private readonly timeoutMs: number;
  private readonly totalTimeoutMs?: number;
  private readonly policy: ResolvedRetryPolicy;
  private readonly sleepImpl: SleepLike;
  private readonly onRetry?: (info: RetryInfo) => void;
  private onUnauthorized?: () => Promise<string | null>;
  private refreshInFlight?: Promise<string | null>;

  constructor(options: ApiClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, "");
    this.token = options.token;
    this.apiKey = options.apiKey;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.credentials = options.credentials ?? "include";
    this.timeoutMs = options.timeoutMs ?? 20_000;
    this.totalTimeoutMs = options.totalTimeoutMs;
    this.sleepImpl = options.sleepImpl ?? sleep;
    this.onRetry = options.onRetry;
    this.policy = resolveRetryPolicy(options);
    this.onUnauthorized = options.onUnauthorized;
  }

  setToken(token: string | undefined): void {
    this.token = token;
  }

  setUnauthorizedHandler(handler: (() => Promise<string | null>) | undefined): void {
    this.onUnauthorized = handler;
  }

  setApiKey(apiKey: string | undefined): void {
    this.apiKey = apiKey;
  }

  async request<T>(
    method: string,
    path: string,
    body?: unknown,
    options: RequestOptions = {},
  ): Promise<T> {
    const url = this.buildUrl(path, options.query);
    const upperMethod = method.toUpperCase();
    const retryableMethod = this.policy.retryMethods.has(upperMethod);
    const deadline =
      this.totalTimeoutMs !== undefined ? Date.now() + this.totalTimeoutMs : undefined;
    let attempt = 0;
    let authRetried = false;

    for (;;) {
      if (options.signal?.aborted) throw abortError();
      if (deadline !== undefined && Date.now() >= deadline) throw timeoutError();

      attempt += 1;
      const requestToken = this.token;
      let response: Response;
      try {
        response = await this.once(url, method, body, options, deadline);
      } catch (error) {
        if (options.signal?.aborted) throw error;
        const timedOut = isTimeoutError(error);
        const networkFailure =
          timedOut ||
          error instanceof TypeError ||
          (error instanceof Error && error.name === "AbortError");
        if (
          !networkFailure ||
          !retryableMethod ||
          !this.policy.retryOnNetworkError ||
          attempt > this.policy.maxRetries
        ) {
          throw error;
        }
        const delayMs = this.backoffDelay(attempt);
        this.notifyRetry({
          attempt,
          maxRetries: this.policy.maxRetries,
          delayMs,
          method: upperMethod,
          url,
          reason: timedOut ? "timeout" : "network",
          source: "backoff",
        });
        await this.waitBeforeRetry(delayMs, options.signal, deadline);
        continue;
      }

      if (
        response.status === 401 &&
        !authRetried &&
        !options.skipAuthRefresh &&
        this.token &&
        this.onUnauthorized
      ) {
        authRetried = true;
        const originalError = await this.errorFromResponse(response);
        // A concurrent request may already have replaced the token while this
        // response was in flight; retry with it instead of refreshing again.
        const refreshed =
          requestToken !== undefined && this.token && this.token !== requestToken
            ? this.token
            : await this.refreshAccessToken();
        if (refreshed) continue;
        throw originalError;
      }

      if (this.shouldRetryStatus(response.status, retryableMethod, attempt)) {
        const retryAfterMs = parseRetryAfter(
          readHeader(response, "retry-after"),
          Date.now(),
        );
        const useRetryAfter =
          this.policy.respectRetryAfter &&
          (response.status === 429 || response.status === 503) &&
          retryAfterMs !== null &&
          retryAfterMs <= this.policy.maxRetryAfterMs;
        if (
          this.policy.respectRetryAfter &&
          (response.status === 429 || response.status === 503) &&
          retryAfterMs !== null &&
          retryAfterMs > this.policy.maxRetryAfterMs
        ) {
          return await this.parse<T>(response);
        }
        const delayMs = useRetryAfter ? retryAfterMs : this.backoffDelay(attempt);
        await discardResponse(response);
        this.notifyRetry({
          attempt,
          maxRetries: this.policy.maxRetries,
          delayMs,
          method: upperMethod,
          url,
          reason: "status",
          source: useRetryAfter ? "retry-after" : "backoff",
          statusCode: response.status,
          retryAfterMs: retryAfterMs ?? undefined,
        });
        await this.waitBeforeRetry(delayMs, options.signal, deadline);
        continue;
      }

      return await this.parse<T>(response);
    }
  }

  async requestPage<T>(
    path: string,
    query: Query = {},
    options: RequestOptions = {},
  ): Promise<Page<T>> {
    return this.request<Page<T>>("GET", path, undefined, { ...options, query });
  }

  private shouldRetryStatus(status: number, retryableMethod: boolean, attempt: number): boolean {
    if (!retryableMethod) return false;
    if (attempt > this.policy.maxRetries) return false;
    const allowlist = this.policy.retryStatuses;
    if (allowlist) return allowlist.has(status);
    return status === 429 || status >= 500;
  }

  private backoffDelay(attempt: number): number {
    if (!this.policy.jitter) {
      return Math.min(
        this.policy.baseDelayMs * 2 ** Math.max(attempt - 1, 0),
        this.policy.maxDelayMs,
      );
    }
    return backoffDelayMs(attempt, this.policy.baseDelayMs, this.policy.maxDelayMs);
  }

  private notifyRetry(info: RetryInfo): void {
    if (!this.onRetry) return;
    try {
      this.onRetry(info);
    } catch {
      // Logging/metrics hooks must never break the request.
    }
  }

  private async waitBeforeRetry(
    delayMs: number,
    signal: AbortSignal | undefined,
    deadline: number | undefined,
  ): Promise<void> {
    if (signal?.aborted) throw abortError();
    let waitMs = Math.max(0, delayMs);
    if (deadline !== undefined) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw timeoutError();
      waitMs = Math.min(waitMs, remaining);
    }
    if (waitMs > 0) await this.delay(waitMs, signal);
    if (signal?.aborted) throw abortError();
    if (deadline !== undefined && Date.now() >= deadline) throw timeoutError();
  }

  private delay(ms: number, signal: AbortSignal | undefined): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(abortError());
        return;
      }
      let settled = false;
      const cleanup = () => signal?.removeEventListener("abort", onAbort);
      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(abortError());
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      Promise.resolve(this.sleepImpl(ms)).then(
        () => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve();
        },
        (error) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(error);
        },
      );
    });
  }

  private refreshAccessToken(): Promise<string | null> {
    if (this.refreshInFlight) return this.refreshInFlight;
    const handler = this.onUnauthorized;
    if (!handler) return Promise.resolve(null);
    const run = (async (): Promise<string | null> => {
      const refreshed = await handler();
      if (refreshed) {
        this.token = refreshed;
        return refreshed;
      }
      return null;
    })();
    this.refreshInFlight = run;
    const clear = () => {
      if (this.refreshInFlight === run) this.refreshInFlight = undefined;
    };
    run.then(clear, clear);
    return run;
  }

  private async once(
    url: string,
    method: string,
    body: unknown,
    options: RequestOptions,
    deadline: number | undefined,
  ): Promise<Response> {
    const headers: Record<string, string> = {
      accept: "application/json",
      ...options.headers,
    };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    if (this.apiKey) headers["x-api-key"] = this.apiKey;
    if (options.idempotencyKey) headers["idempotency-key"] = options.idempotencyKey;

    if (options.signal?.aborted) throw abortError();
    let attemptTimeoutMs = this.timeoutMs;
    if (deadline !== undefined) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw timeoutError();
      attemptTimeoutMs = Math.min(attemptTimeoutMs, remaining);
    }
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, Math.max(0, attemptTimeoutMs));
    const abort = () => controller.abort();
    options.signal?.addEventListener("abort", abort);
    try {
      const response = await this.fetchImpl(url, {
        method,
        headers,
        credentials: this.credentials,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      if (timedOut && !options.signal?.aborted) {
        await discardResponse(response);
        throw timeoutError();
      }
      return response;
    } catch (error) {
      if (timedOut && !options.signal?.aborted) throw timeoutError();
      throw error;
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
    }
  }

  private async parse<T>(response: Response): Promise<T> {
    const text = await response.text();
    const payload = text ? safeJson(text) : undefined;
    if (!response.ok) throw this.apiError(response, payload);
    return payload as T;
  }

  private async errorFromResponse(response: Response): Promise<ApiError> {
    const text = await response.text();
    const payload = text ? safeJson(text) : undefined;
    return this.apiError(response, payload);
  }

  private apiError(response: Response, payload: unknown): ApiError {
    const body = (payload ?? {}) as Partial<ApiErrorBody>;
    const headers = headersToRecord(response);
    return new ApiError(
      {
        statusCode: response.status,
        code: body.code ?? `HTTP_${response.status}`,
        message: body.message ?? `request failed with status ${response.status}`,
        details: body.details,
        requestId: body.requestId,
      },
      {
        headers,
        retryAfterMs: parseRetryAfter(readHeader(response, "retry-after"), Date.now()) ?? undefined,
        requestId: readHeader(response, "x-request-id") ?? undefined,
      },
    );
  }

  private buildUrl(path: string, query?: Query): string {
    const url = new URL(`${this.baseUrl}${path.startsWith("/") ? path : `/${path}`}`);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined && value !== null && value !== "") {
        url.searchParams.set(key, String(value));
      }
    }
    return url.toString();
  }
}

function resolveRetryPolicy(options: ApiClientOptions): ResolvedRetryPolicy {
  const input = options.retryPolicy ?? {};
  const maxRetriesRaw = options.maxRetries ?? input.maxRetries ?? DEFAULT_RETRY_POLICY.maxRetries;
  return {
    maxRetries: Number.isFinite(maxRetriesRaw) ? Math.max(0, Math.floor(maxRetriesRaw)) : 0,
    baseDelayMs: Math.max(0, input.baseDelayMs ?? DEFAULT_RETRY_POLICY.baseDelayMs),
    maxDelayMs: Math.max(0, input.maxDelayMs ?? DEFAULT_RETRY_POLICY.maxDelayMs),
    jitter: input.jitter ?? DEFAULT_RETRY_POLICY.jitter,
    retryMethods: new Set(
      (input.retryMethods ?? [...DEFAULT_RETRY_POLICY.retryMethods]).map((method) =>
        method.toUpperCase(),
      ),
    ),
    retryOnNetworkError:
      input.retryOnNetworkError ?? DEFAULT_RETRY_POLICY.retryOnNetworkError,
    retryStatuses: input.retryStatuses ? new Set(input.retryStatuses) : undefined,
    respectRetryAfter: input.respectRetryAfter ?? DEFAULT_RETRY_POLICY.respectRetryAfter,
    maxRetryAfterMs: Math.max(
      0,
      input.maxRetryAfterMs ?? DEFAULT_RETRY_POLICY.maxRetryAfterMs,
    ),
  };
}

/**
 * Parses a `Retry-After` header value: delta-seconds or an HTTP-date. Returns
 * milliseconds, or null when the value is missing/invalid.
 */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds)) return null;
    return Math.max(0, Math.round(seconds * 1000));
  }
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return null;
  return Math.max(0, date - now);
}

function abortError(): Error {
  const error = new Error("request aborted");
  error.name = "AbortError";
  return error;
}

function timeoutError(): Error {
  const error = new Error("request timed out");
  error.name = "AbortError";
  (error as Error & { isTimeout?: boolean }).isTimeout = true;
  return error;
}

function isTimeoutError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { isTimeout?: boolean }).isTimeout === true
  );
}

function readHeader(
  response: Pick<Response, "headers">,
  name: string,
): string | null {
  const headers = response.headers as
    | Headers
    | Record<string, string>
    | undefined;
  if (!headers) return null;
  if (typeof (headers as Headers).get === "function") {
    return (headers as Headers).get(name);
  }
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return String(value);
  }
  return null;
}

function headersToRecord(response: Pick<Response, "headers">): Record<string, string> {
  const headers = response.headers as
    | Headers
    | Record<string, string>
    | undefined;
  const record: Record<string, string> = {};
  if (!headers) return record;
  if (typeof (headers as Headers).forEach === "function") {
    (headers as Headers).forEach((value, key) => {
      record[key.toLowerCase()] = value;
    });
    return record;
  }
  for (const [key, value] of Object.entries(headers)) {
    record[key.toLowerCase()] = String(value);
  }
  return record;
}

async function discardResponse(response: Response): Promise<void> {
  try {
    if (response.body && typeof response.body.cancel === "function") {
      await response.body.cancel();
    } else if (!response.bodyUsed && typeof response.text === "function") {
      await response.text();
    }
  } catch {
    // The body may already be consumed or locked; never fail a retry on cleanup.
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return { message: text.slice(0, 500) };
  }
}
