import * as http from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { beforeEach, describe, expect, it, vi } from "vitest";

const dnsLookup = vi.hoisted(() => vi.fn());

vi.mock("node:dns/promises", () => ({ lookup: dnsLookup }));

import {
  createPinnedDispatcher,
  isForbiddenAddress,
  postJsonWebhook,
  resolveWebhookTarget,
} from "./url-guard";

describe("webhook url guard default resolver and pinned lookup", () => {
  beforeEach(() => {
    dnsLookup.mockReset();
  });

  it("maps default DNS answers to resolved address families", async () => {
    dnsLookup.mockResolvedValue([
      { address: "93.184.216.34", family: 4 },
      { address: "2606:2800:220:1:248:1893:25c8:1946", family: 6 },
    ]);
    const target = await resolveWebhookTarget("https://hooks.example.com/wpay");
    expect(dnsLookup).toHaveBeenCalledWith("hooks.example.com", { all: true, verbatim: true });
    expect(target.addresses).toEqual([
      { address: "93.184.216.34", family: 4 },
      { address: "2606:2800:220:1:248:1893:25c8:1946", family: 6 },
    ]);

    dnsLookup.mockResolvedValue([{ address: "93.184.216.34", family: "IPv4" as never }]);
    const oddFamily = await resolveWebhookTarget("https://hooks.example.com/wpay");
    expect(oddFamily.addresses).toEqual([{ address: "93.184.216.34", family: 4 }]);
  });

  it("rejects embedded IPv4 literals and unparseable IPv6", () => {
    expect(isForbiddenAddress("::ffff:127.0.0.1")).toBe(true);
    expect(isForbiddenAddress("::ffff:10.0.0.1")).toBe(true);
    expect(isForbiddenAddress("::127.0.0.1")).toBe(true);
    expect(isForbiddenAddress("::ffff:8.8.8.8")).toBe(false);
    expect(isForbiddenAddress("::ffff:999.1.1.1")).toBe(true);
    expect(isForbiddenAddress("64:ff9b::127.0.0.1")).toBe(true);
    expect(isForbiddenAddress("64:ff9b::8.8.8.8")).toBe(false);
    expect(isForbiddenAddress("1:2:3:4:5:6:7:8:9")).toBe(true);
  });

  it("rejects pinned lookups on hostname mismatch, empty targets, and forbidden addresses", async () => {
    const target = await resolveWebhookTarget("https://hooks.example.com/wpay", {
      resolver: async () => [{ address: "93.184.216.34", family: 4 }],
    });
    type LookupFn = (
      hostname: string,
      options: { all?: boolean },
      callback: (error: Error | null, addressOrList: unknown, family?: number) => void,
    ) => void;
    const lookupFor = (resolved: typeof target): LookupFn =>
      (createPinnedDispatcher(resolved) as unknown as { options: { lookup: LookupFn } }).options
        .lookup;
    const lookup = lookupFor(target);

    const calls: Array<{ error: Error | null; value: unknown; family?: number }> = [];
    lookup("other.example.com", { all: false }, (error, value, family) =>
      calls.push({ error, value, family }),
    );
    lookup("other.example.com", { all: true }, (error, value) =>
      calls.push({ error, value }),
    );
    expect(calls[0]?.error?.message).toMatch(/hostname mismatch/);
    expect(calls[1]?.error?.message).toMatch(/hostname mismatch/);
    expect(calls[1]?.value).toEqual([]);

    const emptyLookup = lookupFor({
      ...target,
      addresses: [],
    });
    emptyLookup("hooks.example.com", {}, (error, value) =>
      calls.push({ error, value }),
    );
    expect(calls[2]?.error?.message).toMatch(/no allowed address/);

    const privateTarget = await resolveWebhookTarget("https://hooks.example.com/wpay", {
      resolver: async () => [{ address: "127.0.0.1", family: 4 }],
      allowPrivateTargets: true,
    });
    const privateLookup = lookupFor(privateTarget);
    const allowedTarget = { ...privateTarget, allowPrivateTargets: false };
    const blockedLookup = lookupFor(allowedTarget);
    blockedLookup("hooks.example.com", { all: true }, (error, value) =>
      calls.push({ error, value }),
    );
    expect(calls[3]?.error?.message).toMatch(/forbidden address/);

    privateLookup("hooks.example.com", {}, (error, value, family) =>
      calls.push({ error, value, family }),
    );
    expect(calls[4]).toEqual({ error: null, value: "127.0.0.1", family: 4 });

    const success: unknown[] = [];
    lookup("hooks.example.com", {}, (error, value, family) =>
      success.push({ error, value, family }),
    );
    lookup("hooks.example.com", { all: true }, (error, value) => success.push({ error, value }));
    expect(success).toEqual([
      { error: null, value: "93.184.216.34", family: 4 },
      { error: null, value: [{ address: "93.184.216.34", family: 4 }] },
    ]);
  });

  it("aborts deliveries that exceed the timeout", async () => {
    const server = createServer(() => {
      // Intentionally never respond so the request times out.
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      await expect(
        postJsonWebhook(`http://hooks.example.com:${port}/hook`, {
          body: "{}",
          headers: {},
          timeoutMs: 50,
          resolver: async () => [{ address: "127.0.0.1", family: 4 }],
          allowPrivateTargets: true,
        }),
      ).rejects.toThrow(/timed out/);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("destroys the request when its timeout event fires", async () => {
    const server = createServer(() => undefined);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    const originalSetTimeout = http.ClientRequest.prototype.setTimeout;
    http.ClientRequest.prototype.setTimeout = function (ms: number) {
      setTimeout(() => this.emit("timeout"), Math.min(ms, 1));
      return this;
    } as typeof originalSetTimeout;
    try {
      await expect(
        postJsonWebhook(`http://hooks.example.com:${port}/hook`, {
          body: "{}",
          headers: {},
          timeoutMs: 1_000,
          resolver: async () => [{ address: "127.0.0.1", family: 4 }],
          allowPrivateTargets: true,
        }),
      ).rejects.toThrow(/timed out/);
    } finally {
      http.ClientRequest.prototype.setTimeout = originalSetTimeout;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
