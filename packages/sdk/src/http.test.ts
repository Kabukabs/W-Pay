import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, HttpClient, parseRetryAfter, type RetryInfo } from "./http";

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function makeClient(
  fetchImpl: (url: string, init?: RequestInit) => Response | Promise<Response>,
  options: Partial<ConstructorParameters<typeof HttpClient>[0]> = {},
) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    fetchImpl(String(input), init),
  );
  const sleeps: number[] = [];
  const sleepImpl = vi.fn(async (ms: number) => {
    sleeps.push(ms);
  });
  const retries: RetryInfo[] = [];
  const http = new HttpClient({
    baseUrl: "https://api.wpay.test",
    fetchImpl: fetchMock as unknown as typeof fetch,
    sleepImpl,
    onRetry: (info) => retries.push(info),
    ...options,
  });
  return { http, fetchMock, sleeps, sleepImpl, retries };
}

function authHeader(init?: RequestInit): string | undefined {
  return (init?.headers as Record<string, string> | undefined)?.authorization;
}

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("HttpClient retries and backoff", () => {
  it("retries GET 5xx with exponential backoff and jitter", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    let calls = 0;
    const { http, sleeps, retries } = makeClient(
      () => {
        calls += 1;
        return calls < 3 ? jsonResponse({ message: "boom" }, 500) : jsonResponse({ ok: true });
      },
      { retryPolicy: { baseDelayMs: 100, maxDelayMs: 1000, maxRetries: 2 } },
    );

    await expect(http.request("GET", "/v1/x")).resolves.toEqual({ ok: true });
    expect(calls).toBe(3);
    expect(sleeps).toEqual([100, 200]);
    expect(retries).toHaveLength(2);
    expect(retries[0]).toMatchObject({
      attempt: 1,
      reason: "status",
      source: "backoff",
      statusCode: 500,
      delayMs: 100,
    });
    expect(retries[1]).toMatchObject({ attempt: 2, statusCode: 500, delayMs: 200 });
  });

  it("can disable jitter for deterministic exponential delays", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.99);
    let calls = 0;
    const { http, sleeps } = makeClient(
      () => {
        calls += 1;
        return calls < 3 ? jsonResponse({ message: "boom" }, 502) : jsonResponse({ ok: true });
      },
      { retryPolicy: { baseDelayMs: 100, maxDelayMs: 150, jitter: false, maxRetries: 2 } },
    );

    await http.request("GET", "/v1/x");
    expect(sleeps).toEqual([100, 150]);
  });

  it("stops after maxRetries and surfaces the last ApiError", async () => {
    const { http, fetchMock, sleeps } = makeClient(
      () => jsonResponse({ code: "INTERNAL", message: "down" }, 500),
      { maxRetries: 2, retryPolicy: { baseDelayMs: 10 } },
    );

    await expect(http.request("GET", "/v1/x")).rejects.toMatchObject({
      statusCode: 500,
      code: "INTERNAL",
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sleeps).toHaveLength(2);
  });

  it("does not retry POST unless the method is explicitly allowed", async () => {
    const blocked = makeClient(() => jsonResponse({ message: "boom" }, 500));
    await expect(blocked.http.request("POST", "/v1/x", { a: 1 })).rejects.toBeInstanceOf(ApiError);
    expect(blocked.fetchMock).toHaveBeenCalledTimes(1);
    expect(blocked.sleeps).toEqual([]);

    let calls = 0;
    const allowed = makeClient(
      () => {
        calls += 1;
        return calls === 1 ? jsonResponse({ message: "boom" }, 503) : jsonResponse({ ok: true });
      },
      { retryPolicy: { retryMethods: ["POST"], baseDelayMs: 5 } },
    );
    await expect(allowed.http.request("POST", "/v1/x", { a: 1 })).resolves.toEqual({ ok: true });
    expect(calls).toBe(2);
  });

  it("retries network errors and records them separately from timeouts", async () => {
    let calls = 0;
    const { http, retries, sleepImpl } = makeClient(
      () => {
        calls += 1;
        if (calls === 1) return Promise.reject(new TypeError("fetch failed"));
        return jsonResponse({ ok: true });
      },
      { retryPolicy: { baseDelayMs: 5 } },
    );

    await expect(http.request("GET", "/v1/x")).resolves.toEqual({ ok: true });
    expect(calls).toBe(2);
    expect(sleepImpl).toHaveBeenCalledTimes(1);
    expect(retries[0]).toMatchObject({ reason: "network", source: "backoff" });
  });

  it("retries a per-attempt timeout as a timeout failure", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          });
        }),
    );
    const retries: RetryInfo[] = [];
    const http = new HttpClient({
      baseUrl: "https://api.wpay.test",
      fetchImpl: fetchMock as unknown as typeof fetch,
      timeoutMs: 10,
      onRetry: (info) => retries.push(info),
      retryPolicy: { maxRetries: 1, baseDelayMs: 1 },
      sleepImpl: async () => {},
    });

    const pending = http.request("GET", "/v1/x");
    const assertion = expect(pending).rejects.toMatchObject({
      name: "AbortError",
      isTimeout: true,
    });
    await vi.advanceTimersByTimeAsync(10);
    await vi.advanceTimersByTimeAsync(10);
    await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(retries[0]).toMatchObject({ reason: "timeout", source: "backoff" });
  });

  it("does not retry when the caller aborts during backoff", async () => {
    const controller = new AbortController();
    const { http, fetchMock } = makeClient(
      () => jsonResponse({ message: "boom" }, 500),
      {
        sleepImpl: () => {
          controller.abort();
          return new Promise<void>(() => {});
        },
      },
    );

    await expect(
      http.request("GET", "/v1/x", undefined, { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not call fetch when the caller signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const { http, fetchMock } = makeClient(() => jsonResponse({ ok: true }));
    await expect(
      http.request("GET", "/v1/x", undefined, { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("enforces totalTimeoutMs across attempts and backoff", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () => jsonResponse({ message: "boom" }, 500));
    const http = new HttpClient({
      baseUrl: "https://api.wpay.test",
      fetchImpl: fetchMock as unknown as typeof fetch,
      totalTimeoutMs: 500,
      retryPolicy: { maxRetries: 5, baseDelayMs: 1000 },
    });

    const pending = http.request("GET", "/v1/x");
    const assertion = expect(pending).rejects.toMatchObject({
      name: "AbortError",
      isTimeout: true,
    });
    await vi.advanceTimersByTimeAsync(500);
    await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("cancels failed response bodies before retrying", async () => {
    const cancel = vi.fn(async () => {});
    const fakeFailure = {
      status: 503,
      ok: false,
      headers: new Headers(),
      body: { cancel },
    } as unknown as Response;
    let calls = 0;
    const { http } = makeClient(
      () => {
        calls += 1;
        return calls === 1 ? fakeFailure : jsonResponse({ ok: true });
      },
      { retryPolicy: { baseDelayMs: 1 } },
    );

    await expect(http.request("GET", "/v1/x")).resolves.toEqual({ ok: true });
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});

describe("HttpClient Retry-After handling", () => {
  it("honors Retry-After seconds on 429 deterministically", async () => {
    let calls = 0;
    const { http, sleeps, retries } = makeClient(
      () => {
        calls += 1;
        return calls === 1
          ? jsonResponse({ code: "RATE_LIMITED", message: "slow down" }, 429, {
              "retry-after": "2",
            })
          : jsonResponse({ ok: true });
      },
      { retryPolicy: { baseDelayMs: 7 } },
    );

    await expect(http.request("GET", "/v1/x")).resolves.toEqual({ ok: true });
    expect(sleeps).toEqual([2000]);
    expect(retries[0]).toMatchObject({
      source: "retry-after",
      statusCode: 429,
      retryAfterMs: 2000,
      delayMs: 2000,
    });
  });

  it("honors an HTTP-date Retry-After on 503", async () => {
    const base = Date.UTC(2026, 0, 1, 0, 0, 0);
    vi.spyOn(Date, "now").mockReturnValue(base);
    const date = new Date(base + 3000).toUTCString();
    let calls = 0;
    const { http, sleeps, retries } = makeClient(
      () => {
        calls += 1;
        return calls === 1
          ? jsonResponse({ message: "maintenance" }, 503, { "retry-after": date })
          : jsonResponse({ ok: true });
      },
      { retryPolicy: { baseDelayMs: 9 } },
    );

    await http.request("GET", "/v1/x");
    expect(sleeps).toEqual([3000]);
    expect(retries[0]).toMatchObject({ source: "retry-after", retryAfterMs: 3000 });
  });

  it("surfaces ApiError metadata when Retry-After exceeds maxRetryAfterMs", async () => {
    const { http, fetchMock, sleeps } = makeClient(
      () =>
        jsonResponse({ code: "RATE_LIMITED", message: "too many" }, 429, {
          "retry-after": "900",
          "x-request-id": "req-1",
        }),
      { retryPolicy: { maxRetryAfterMs: 60_000 } },
    );

    const error = await http.request("GET", "/v1/x").catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      statusCode: 429,
      code: "RATE_LIMITED",
      retryAfterMs: 900_000,
      requestId: "req-1",
    });
    expect((error as ApiError).headers["retry-after"]).toBe("900");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sleeps).toEqual([]);
  });

  it("does not retry a 429 POST but still exposes Retry-After on ApiError", async () => {
    const { http, fetchMock } = makeClient(() =>
      jsonResponse({ code: "RATE_LIMITED", message: "too many" }, 429, {
        "retry-after": "5",
      }),
    );

    await expect(http.request("POST", "/v1/x", {})).rejects.toMatchObject({
      statusCode: 429,
      code: "RATE_LIMITED",
      retryAfterMs: 5000,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("falls back to backoff when Retry-After is invalid", async () => {
    let calls = 0;
    const { http, sleeps, retries } = makeClient(
      () => {
        calls += 1;
        return calls === 1
          ? jsonResponse({ message: "busy" }, 503, { "retry-after": "not-a-date" })
          : jsonResponse({ ok: true });
      },
      { retryPolicy: { baseDelayMs: 25, jitter: false } },
    );

    await http.request("GET", "/v1/x");
    expect(sleeps).toEqual([25]);
    expect(retries[0]).toMatchObject({ source: "backoff" });
  });

  it("parses Retry-After seconds and dates", () => {
    const now = Date.UTC(2026, 0, 1, 0, 0, 0);
    expect(parseRetryAfter("3", now)).toBe(3000);
    expect(parseRetryAfter("0", now)).toBe(0);
    expect(parseRetryAfter(new Date(now + 4000).toUTCString(), now)).toBe(4000);
    expect(parseRetryAfter(new Date(now - 5000).toUTCString(), now)).toBe(0);
    expect(parseRetryAfter("", now)).toBeNull();
    expect(parseRetryAfter("garbage", now)).toBeNull();
    expect(parseRetryAfter(null, now)).toBeNull();
  });
});

describe("HttpClient single-flight auth refresh", () => {
  it("single-flights concurrent 401 refreshes and applies the new token", async () => {
    let resolveRefresh: ((token: string | null) => void) | undefined;
    const onUnauthorized = vi.fn(
      () =>
        new Promise<string | null>((resolve) => {
          resolveRefresh = resolve;
        }),
    );
    const { http, fetchMock } = makeClient(
      (_url, init) => {
        if (authHeader(init) === "Bearer old") {
          return jsonResponse({ code: "UNAUTHORIZED", message: "expired" }, 401);
        }
        return jsonResponse({ ok: true });
      },
      { token: "old", onUnauthorized },
    );

    const first = http.request<{ ok: boolean }>("GET", "/v1/a");
    const second = http.request<{ ok: boolean }>("GET", "/v1/b");
    await flush();
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    resolveRefresh?.("new");
    await expect(Promise.all([first, second])).resolves.toEqual([{ ok: true }, { ok: true }]);

    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    const authHeaders = fetchMock.mock.calls.map(([, init]) => authHeader(init as RequestInit));
    expect(authHeaders).toEqual([
      "Bearer old",
      "Bearer old",
      "Bearer new",
      "Bearer new",
    ]);
  });

  it("surfaces the original 401 consistently when refresh returns null", async () => {
    const onUnauthorized = vi.fn(async () => null);
    const { http, fetchMock } = makeClient(
      () => jsonResponse({ code: "UNAUTHORIZED", message: "expired" }, 401),
      { token: "old", onUnauthorized, maxRetries: 0 },
    );

    const results = await Promise.allSettled([
      http.request("GET", "/v1/a"),
      http.request("GET", "/v1/b"),
    ]);
    expect(results.every((result) => result.status === "rejected")).toBe(true);
    for (const result of results) {
      if (result.status === "rejected") {
        expect(result.reason).toBeInstanceOf(ApiError);
        expect(result.reason).toMatchObject({ statusCode: 401, code: "UNAUTHORIZED" });
      }
    }
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("propagates a refresh failure without retrying or looping", async () => {
    const refreshError = new Error("refresh endpoint unavailable");
    const onUnauthorized = vi.fn(async () => {
      throw refreshError;
    });
    const { http, fetchMock } = makeClient(
      () => jsonResponse({ code: "UNAUTHORIZED", message: "expired" }, 401),
      { token: "old", onUnauthorized },
    );

    const results = await Promise.allSettled([
      http.request("GET", "/v1/a"),
      http.request("GET", "/v1/b"),
    ]);
    expect(results).toEqual([
      { status: "rejected", reason: refreshError },
      { status: "rejected", reason: refreshError },
    ]);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not refresh auth endpoints that opt out", async () => {
    const onUnauthorized = vi.fn(async () => "new");
    const { http, fetchMock } = makeClient(
      () => jsonResponse({ code: "UNAUTHORIZED", message: "bad login" }, 401),
      { token: "old", onUnauthorized },
    );

    await expect(
      http.request("POST", "/v1/auth/login", {}, { skipAuthRefresh: true }),
    ).rejects.toMatchObject({ statusCode: 401 });
    expect(onUnauthorized).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("only refreshes once per request and returns the second 401", async () => {
    const onUnauthorized = vi.fn(async () => "new");
    const { http, fetchMock } = makeClient(
      () => jsonResponse({ code: "UNAUTHORIZED", message: "still denied" }, 401),
      { token: "old", onUnauthorized },
    );

    await expect(http.request("GET", "/v1/a")).rejects.toMatchObject({
      statusCode: 401,
      code: "UNAUTHORIZED",
    });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
