import { Networks } from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";
import {
  RpcAbortError,
  RpcJsonRpcError,
  RpcSubmissionError,
  RpcTimeoutError,
  RpcUnavailableError,
  ResilientRpcClient,
  redactRpcUrl,
  type RpcClientOptions,
} from "./rpc";
import { SorobanGateway } from "./soroban";

function jsonResponse(result: unknown, status = 200): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function errorResponse(error: unknown, status = 200): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function httpError(status: number, body = "unavailable"): Response {
  return new Response(body, { status, headers: { "content-type": "text/plain" } });
}

function network(passphrase: string = Networks.TESTNET) {
  return {
    friendbotUrl: null,
    passphrase,
    protocolVersion: 22,
  };
}

function baseOptions(overrides: RpcClientOptions = {}): RpcClientOptions {
  return {
    timeoutMs: 200,
    maxAttempts: 3,
    backoffBaseMs: 100,
    backoffMaxMs: 1_000,
    retryJitter: () => 0.5,
    sleep: async () => {},
    ...overrides,
  };
}

describe("ResilientRpcClient configuration", () => {
  it("requires at least one valid http(s) endpoint and deduplicates preserving order", () => {
    expect(() => new ResilientRpcClient({ rpcUrls: [] })).toThrow(/at least one/);
    expect(() => new ResilientRpcClient({ rpcUrls: ["ftp://rpc.example"] })).toThrow(/http or https/);
    expect(() => new ResilientRpcClient({ rpcUrls: ["not a url"] })).toThrow(/invalid Soroban RPC URL/);

    const client = new ResilientRpcClient({
      rpcUrls: ["https://a.example", "https://b.example", "https://a.example"],
      fetch: (async () => jsonResponse(network("net-1"))) as unknown as typeof fetch,
    });
    expect(client.rpcUrls).toEqual(["https://a.example", "https://b.example"]);
    expect(client.url).toBe("https://a.example");
  });

  it("redacts credentials and query tokens from displayed URLs", () => {
    expect(redactRpcUrl("https://user:secret@rpc.example/path?apiKey=abc#frag")).toBe(
      "https://***@rpc.example/path",
    );
    expect(redactRpcUrl("https://rpc.example/path")).toBe("https://rpc.example/path");
  });
});

describe("ResilientRpcClient read resilience", () => {
  it("fails over to the next endpoint on transient HTTP errors and records endpoint health", async () => {
    const calls: string[] = [];
    const delays: number[] = [];
    const fetchImpl = (async (url: string | URL | Request) => {
      calls.push(String(url));
      if (String(url).includes("rpc1")) return httpError(503);
      return jsonResponse(network("net-42"));
    }) as unknown as typeof fetch;

    const client = new ResilientRpcClient({
      rpcUrls: [
        "https://user:secret@rpc1.example/?token=hidden",
        "https://rpc2.example",
      ],
      ...baseOptions(),
      fetch: fetchImpl,
      sleep: async (ms) => {
        delays.push(ms);
      },
    });

    const response = await client.getNetwork();
    expect(response.passphrase).toBe("net-42");
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain("rpc1.example");
    expect(calls[1]).toContain("rpc2.example");
    expect(delays).toEqual([75]);
    expect(client.lastEndpoint).toBe("https://rpc2.example");

    const health = client.getEndpointHealth();
    expect(health[0]).toMatchObject({
      url: "https://***@rpc1.example",
      state: "closed",
      failures: 1,
      totalFailures: 1,
      successes: 0,
    });
    expect(health[0]?.lastError).toContain("HTTP 503");
    expect(health[1]).toMatchObject({ state: "closed", failures: 0, successes: 1 });
    expect(client.getHealth().status).toBe("up");
  });

  it("retries transient JSON-RPC internal errors across endpoints", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string | URL | Request) => {
      calls.push(String(url));
      if (calls.length === 1) {
        return errorResponse({ code: -32603, message: "internal error: temporarily busy" });
      }
      return jsonResponse(network("net-7"));
    }) as unknown as typeof fetch;
    const client = new ResilientRpcClient({
      rpcUrls: ["https://rpc1.example", "https://rpc2.example"],
      ...baseOptions(),
      fetch: fetchImpl,
    });
    const response = await client.getNetwork();
    expect(response.passphrase).toBe("net-7");
    expect(calls).toHaveLength(2);
    expect(client.lastEndpoint).toBe("https://rpc2.example");
  });

  it("bounds retries and exponential backoff with jitter before failing", async () => {
    const calls: string[] = [];
    const delays: number[] = [];
    const fetchImpl = (async (url: string | URL | Request) => {
      calls.push(String(url));
      return httpError(500);
    }) as unknown as typeof fetch;
    const client = new ResilientRpcClient({
      rpcUrls: ["https://rpc1.example", "https://rpc2.example"],
      ...baseOptions({
        maxAttempts: 3,
        backoffBaseMs: 100,
        backoffMaxMs: 1_000,
        retryJitter: () => 0.5,
      }),
      fetch: fetchImpl,
      sleep: async (ms) => {
        delays.push(ms);
      },
    });

    const error = await client.getNetwork().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RpcUnavailableError);
    const unavailable = error as RpcUnavailableError;
    expect(unavailable.attempts).toHaveLength(3);
    expect(unavailable.attempts.map((attempt) => attempt.url)).toEqual([
      "https://rpc1.example",
      "https://rpc2.example",
      "https://rpc1.example",
    ]);
    expect(unavailable.message).toContain("all Soroban RPC endpoints failed after 3 attempt(s)");
    expect(calls).toHaveLength(3);
    expect(delays).toEqual([75, 150]);
  });

  it("does not retry deterministic application/JSON-RPC errors", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return errorResponse({ code: -32602, message: "invalid params" });
    }) as unknown as typeof fetch;
    const client = new ResilientRpcClient({
      rpcUrls: ["https://rpc1.example", "https://rpc2.example"],
      ...baseOptions({ maxAttempts: 5 }),
      fetch: fetchImpl,
    });

    const error = await client.getNetwork().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RpcJsonRpcError);
    expect((error as RpcJsonRpcError).codeValue).toBe(-32602);
    expect(calls).toBe(1);
    expect(client.getEndpointHealth()[0]).toMatchObject({ state: "closed", successes: 1 });
  });

  it("aborts the in-flight fetch with a bounded timeout", async () => {
    let observedSignal: AbortSignal | undefined;
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      observedSignal = init?.signal ?? undefined;
      return await new Promise<Response>((_resolve, reject) => {
        observedSignal?.addEventListener(
          "abort",
          () => reject(new DOMException("aborted", "AbortError")),
          { once: true },
        );
      });
    }) as unknown as typeof fetch;
    const client = new ResilientRpcClient({
      rpcUrls: ["https://rpc1.example"],
      ...baseOptions({ timeoutMs: 20, maxAttempts: 1 }),
      fetch: fetchImpl,
    });

    const error = await client.getNetwork().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RpcUnavailableError);
    expect((error as RpcUnavailableError).attempts[0]?.error).toContain("timed out after 20ms");
    expect(observedSignal?.aborted).toBe(true);
    expect(client.getEndpointHealth()[0]?.failures).toBe(1);
  });

  it("propagates external cancellation as RpcAbortError and aborts the fetch", async () => {
    let observedSignal: AbortSignal | undefined;
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      observedSignal = init?.signal ?? undefined;
      return await new Promise<Response>((_resolve, reject) => {
        observedSignal?.addEventListener(
          "abort",
          () => reject(new DOMException("aborted", "AbortError")),
          { once: true },
        );
      });
    }) as unknown as typeof fetch;
    const client = new ResilientRpcClient({
      rpcUrls: ["https://rpc1.example"],
      ...baseOptions({ timeoutMs: 5_000, maxAttempts: 3 }),
      fetch: fetchImpl,
    });
    const controller = new AbortController();
    const pending = client.getNetwork({ signal: controller.signal });
    await Promise.resolve();
    controller.abort("caller cancelled");

    const error = await pending.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RpcAbortError);
    expect(observedSignal?.aborted).toBe(true);
  });

  it("opens a circuit after repeated failures, skips the endpoint, and recovers in half-open", async () => {
    let now = 1_000;
    let calls = 0;
    let fail = true;
    const fetchImpl = (async () => {
      calls += 1;
      if (fail) return httpError(503);
      return jsonResponse(network("net-9"));
    }) as unknown as typeof fetch;
    const client = new ResilientRpcClient({
      rpcUrls: ["https://rpc1.example"],
      ...baseOptions({
        maxAttempts: 1,
        circuitFailureThreshold: 2,
        circuitCooldownMs: 500,
      }),
      fetch: fetchImpl,
      now: () => now,
    });

    await expect(client.getNetwork()).rejects.toBeInstanceOf(RpcUnavailableError);
    expect(client.getEndpointHealth()[0]).toMatchObject({
      state: "closed",
      failures: 1,
      healthy: true,
    });
    await expect(client.getNetwork()).rejects.toBeInstanceOf(RpcUnavailableError);
    expect(calls).toBe(2);
    expect(client.getEndpointHealth()[0]).toMatchObject({
      state: "open",
      failures: 2,
      healthy: false,
      nextRetryAt: 1_500,
    });
    expect(client.getHealth()).toMatchObject({
      status: "down",
      openEndpoints: 1,
      healthyEndpoints: 0,
    });

    now = 1_200;
    const skipped = await client.getNetwork().catch((caught: unknown) => caught);
    expect(skipped).toBeInstanceOf(RpcUnavailableError);
    expect((skipped as RpcUnavailableError).message).toContain("circuit-open");
    expect(calls).toBe(2);

    now = 1_500;
    fail = false;
    const recovered = await client.getNetwork();
    expect(recovered.passphrase).toBe("net-9");
    expect(calls).toBe(3);
    expect(client.getEndpointHealth()[0]).toMatchObject({
      state: "closed",
      failures: 0,
      healthy: true,
    });
  });

  it("skips an open primary endpoint and fails over to a healthy endpoint", async () => {
    let online = false;
    let calls = 0;
    const fetchImpl = (async (url: string | URL | Request) => {
      calls += 1;
      if (String(url).includes("rpc1")) return httpError(503);
      return jsonResponse(network(online ? "net-11" : "net-12"));
    }) as unknown as typeof fetch;
    const client = new ResilientRpcClient({
      rpcUrls: ["https://rpc1.example", "https://rpc2.example"],
      ...baseOptions({
        maxAttempts: 1,
        circuitFailureThreshold: 1,
        circuitCooldownMs: 1_000,
      }),
      fetch: fetchImpl,
    });

    await expect(client.getNetwork()).rejects.toBeInstanceOf(RpcUnavailableError);
    expect(client.getEndpointHealth()[0]?.state).toBe("open");
    const callsBefore = calls;
    const response = await client.getNetwork();
    expect(response.passphrase).toBe("net-12");
    expect(calls).toBe(callsBefore + 1);
    expect(client.lastEndpoint).toBe("https://rpc2.example");
    online = true;
  });
});

describe("ResilientRpcClient sendTransaction", () => {
  const transaction = {
    toXDR: () => "AAAA",
    hash: () => ({ toString: () => "deadbeef" }),
  } as unknown as Parameters<ResilientRpcClient["sendTransaction"]>[0];

  it("never retries an ambiguous submit to another endpoint or attempt", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string | URL | Request) => {
      calls.push(String(url));
      return httpError(503);
    }) as unknown as typeof fetch;
    const client = new ResilientRpcClient({
      rpcUrls: ["https://rpc1.example", "https://rpc2.example"],
      ...baseOptions({ maxAttempts: 5 }),
      fetch: fetchImpl,
    });

    const error = await client.sendTransaction(transaction).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RpcSubmissionError);
    expect((error as RpcSubmissionError).ambiguous).toBe(true);
    expect((error as RpcSubmissionError).hash).toBe("deadbeef");
    expect((error as RpcSubmissionError).message).toContain("not retried");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("rpc1.example");
  });

  it("never retries a timed-out submit and marks the outcome unknown", async () => {
    let observedSignal: AbortSignal | undefined;
    let calls = 0;
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      calls += 1;
      observedSignal = init?.signal ?? undefined;
      return await new Promise<Response>((_resolve, reject) => {
        observedSignal?.addEventListener(
          "abort",
          () => reject(new DOMException("aborted", "AbortError")),
          { once: true },
        );
      });
    }) as unknown as typeof fetch;
    const client = new ResilientRpcClient({
      rpcUrls: ["https://rpc1.example", "https://rpc2.example"],
      ...baseOptions({ timeoutMs: 20, maxAttempts: 4 }),
      fetch: fetchImpl,
    });

    const error = await client.sendTransaction(transaction).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RpcSubmissionError);
    expect((error as RpcSubmissionError).hash).toBe("deadbeef");
    expect((error as RpcSubmissionError).message).toContain("timed out");
    expect((error as RpcSubmissionError).message).toContain("not retried");
    expect(calls).toBe(1);
    expect(observedSignal?.aborted).toBe(true);
  });

  it("returns the parsed successful submission result", async () => {
    const fetchImpl = (async () =>
      jsonResponse({
        status: "PENDING",
        hash: "abc123",
        latestLedger: 99,
        latestLedgerCloseTime: "0",
        oldestLedger: 90,
        oldestLedgerCloseTime: "0",
      })) as unknown as typeof fetch;
    const client = new ResilientRpcClient({
      rpcUrls: ["https://rpc1.example"],
      ...baseOptions(),
      fetch: fetchImpl,
    });
    const result = await client.sendTransaction(transaction);
    expect(result.status).toBe("PENDING");
    expect(result.hash).toBe("abc123");
    expect(result.latestLedger).toBe(99);
  });
});

describe("ResilientRpcClient health probes", () => {
  it("aggregates endpoint statuses and reports degraded when one endpoint fails", async () => {
    const fetchImpl = (async (url: string | URL | Request) => {
      if (String(url).includes("rpc1")) return jsonResponse(network("net-1"));
      return httpError(502);
    }) as unknown as typeof fetch;
    const client = new ResilientRpcClient({
      rpcUrls: ["https://rpc1.example", "https://rpc2.example"],
      ...baseOptions({ circuitFailureThreshold: 5 }),
      fetch: fetchImpl,
    });
    const report = await client.checkHealth(500);
    expect(report.status).toBe("degraded");
    expect(report.totalEndpoints).toBe(2);
    expect(report.healthyEndpoints).toBe(1);
    expect(report.lastEndpoint).toBe("https://rpc1.example");
    expect(report.lastError).toContain("https://rpc2.example");
    const endpoints = client.getEndpointHealth();
    expect(endpoints[0]).toMatchObject({ successes: 1, failures: 0 });
    expect(endpoints[1]).toMatchObject({ successes: 0, failures: 1 });
  });

  it("reports down and aborts every probe with one bounded deadline", async () => {
    const signals: AbortSignal[] = [];
    const clearSpy = vi.spyOn(globalThis, "clearTimeout");
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      const signal = init?.signal;
      if (signal) signals.push(signal);
      return await new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener(
          "abort",
          () => reject(new DOMException("aborted", "AbortError")),
          { once: true },
        );
      });
    }) as unknown as typeof fetch;
    const client = new ResilientRpcClient({
      rpcUrls: ["https://rpc1.example", "https://rpc2.example"],
      ...baseOptions({ timeoutMs: 5_000 }),
      fetch: fetchImpl,
    });

    const started = Date.now();
    const report = await client.checkHealth(25);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(report.status).toBe("down");
    expect(report.healthyEndpoints).toBe(0);
    expect(report.totalEndpoints).toBe(2);
    expect(signals).toHaveLength(2);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(clearSpy).toHaveBeenCalled();
    for (const endpoint of client.getEndpointHealth()) {
      expect(endpoint.failures).toBe(1);
    }
    clearSpy.mockRestore();
  });

  it("clears the probe timer on success", async () => {
    const clearSpy = vi.spyOn(globalThis, "clearTimeout");
    const fetchImpl = (async () => jsonResponse(network("net-3"))) as unknown as typeof fetch;
    const client = new ResilientRpcClient({
      rpcUrls: ["https://rpc1.example"],
      ...baseOptions(),
      fetch: fetchImpl,
    });
    const report = await client.checkHealth(5_000);
    expect(report.status).toBe("up");
    expect(clearSpy).toHaveBeenCalled();
    clearSpy.mockRestore();
  });
});

describe("SorobanGateway.awaitTransaction cancellation", () => {
  function gatewayWith(fetchImpl: typeof fetch, overrides: RpcClientOptions = {}) {
    return new SorobanGateway({
      rpcUrls: ["https://rpc1.example"],
      networkPassphrase: Networks.TESTNET,
      contracts: {},
      ...baseOptions({ timeoutMs: 5_000, ...overrides }),
      fetch: fetchImpl,
    });
  }

  function notFound(hash: string) {
    return {
      status: "NOT_FOUND",
      latestLedger: 1,
      latestLedgerCloseTime: "0",
      oldestLedger: 1,
      oldestLedgerCloseTime: "0",
      hash,
    };
  }

  it("stops polling and aborts the in-flight request when the caller aborts", async () => {
    let calls = 0;
    let observedSignal: AbortSignal | undefined;
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      calls += 1;
      observedSignal = init?.signal ?? undefined;
      return await new Promise<Response>((_resolve, reject) => {
        observedSignal?.addEventListener(
          "abort",
          () => reject(new DOMException("aborted", "AbortError")),
          { once: true },
        );
      });
    }) as unknown as typeof fetch;
    const gateway = gatewayWith(fetchImpl);
    const controller = new AbortController();
    const pending = gateway.awaitTransaction("abc", {
      timeoutMs: 5_000,
      pollIntervalMs: 10,
      signal: controller.signal,
    });
    await Promise.resolve();
    controller.abort("stop waiting");

    const outcome = await pending;
    expect(outcome).toEqual({ status: "NOT_FOUND", hash: "abc" });
    expect(calls).toBe(1);
    expect(observedSignal?.aborted).toBe(true);
  });

  it("returns NOT_FOUND on its own deadline and aborts the request", async () => {
    let calls = 0;
    let observedSignal: AbortSignal | undefined;
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      calls += 1;
      observedSignal = init?.signal ?? undefined;
      return await new Promise<Response>((_resolve, reject) => {
        observedSignal?.addEventListener(
          "abort",
          () => reject(new DOMException("aborted", "AbortError")),
          { once: true },
        );
      });
    }) as unknown as typeof fetch;
    const gateway = gatewayWith(fetchImpl);
    const started = Date.now();
    const outcome = await gateway.awaitTransaction("xyz", {
      timeoutMs: 25,
      pollIntervalMs: 10,
    });
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(outcome).toEqual({ status: "NOT_FOUND", hash: "xyz" });
    expect(calls).toBe(1);
    expect(observedSignal?.aborted).toBe(true);
  });

  it("returns immediately for an already-aborted signal and accepts the numeric overload", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return jsonResponse(notFound("already"));
    }) as unknown as typeof fetch;
    const gateway = gatewayWith(fetchImpl);
    const controller = new AbortController();
    controller.abort();
    expect(await gateway.awaitTransaction("already", 1_000, controller.signal)).toEqual({
      status: "NOT_FOUND",
      hash: "already",
    });
    expect(calls).toBe(0);

    const outcome = await gateway.awaitTransaction("poll", 250, { pollIntervalMs: 10 });
    expect(outcome).toEqual({ status: "NOT_FOUND", hash: "poll" });
  });

  it("exposes timeout error class for callers", () => {
    expect(new RpcTimeoutError("x").code).toBe("RPC_TIMEOUT");
  });
});
