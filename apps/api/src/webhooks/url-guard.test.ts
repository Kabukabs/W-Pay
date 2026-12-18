import { describe, expect, it } from "vitest";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
  assertSafeWebhookUrl,
  isForbiddenAddress,
  postJsonWebhook,
  resolveWebhookTarget,
  type HostResolver,
} from "./url-guard";

function resolverReturning(...addresses: string[]): HostResolver {
  return async () => addresses.map((address) => ({
    address,
    family: address.includes(":") ? 6 : 4,
  }));
}

const publicResolver = resolverReturning("93.184.216.34");

describe("webhook url guard", () => {
  it("accepts a normal public https endpoint", async () => {
    await expect(
      assertSafeWebhookUrl("https://hooks.example.com/wpay", {
        requireHttps: true,
        resolver: publicResolver,
      }),
    ).resolves.toBeInstanceOf(URL);
  });

  it("rejects malformed and non-http schemes", async () => {
    await expect(assertSafeWebhookUrl("not a url", { resolver: publicResolver })).rejects.toThrow(
      /valid absolute url/,
    );
    await expect(
      assertSafeWebhookUrl("ftp://example.com/hook", { resolver: publicResolver }),
    ).rejects.toThrow(/http or https/);
    await expect(
      assertSafeWebhookUrl("file:///etc/passwd", { resolver: publicResolver }),
    ).rejects.toThrow(/http or https/);
  });

  it("requires https when production mode is on", async () => {
    await expect(
      assertSafeWebhookUrl("http://hooks.example.com/wpay", {
        requireHttps: true,
        resolver: publicResolver,
      }),
    ).rejects.toThrow(/https in production/);
  });

  it("rejects embedded credentials", async () => {
    await expect(
      assertSafeWebhookUrl("https://user:pass@hooks.example.com/wpay", {
        resolver: publicResolver,
      }),
    ).rejects.toThrow(/credentials/);
  });

  it("rejects loopback and internal hostnames without resolving them", async () => {
    const failing: HostResolver = async () => {
      throw new Error("should not resolve");
    };
    for (const url of [
      "http://localhost:3000/hook",
      "http://api.localhost/hook",
      "http://printer.local/hook",
      "http://metadata.home.arpa/hook",
    ]) {
      await expect(assertSafeWebhookUrl(url, { resolver: failing })).rejects.toThrow(/not allowed/);
    }
  });

  it("rejects private and reserved address literals", async () => {
    for (const url of [
      "http://127.0.0.1/hook",
      "http://127.1.2.3/hook",
      "http://0.0.0.0/hook",
      "http://10.1.2.3/hook",
      "http://172.16.0.1/hook",
      "http://192.168.1.1/hook",
      "http://169.254.169.254/latest/meta-data",
      "http://100.64.0.1/hook",
      "http://224.0.0.1/hook",
      "http://[::1]/hook",
      "http://[fc00::1]/hook",
      "http://[fe80::1]/hook",
      "http://[::ffff:127.0.0.1]/hook",
      "http://[::ffff:10.0.0.1]/hook",
    ]) {
      await expect(
        assertSafeWebhookUrl(url, { resolver: publicResolver }),
      ).rejects.toThrow(/not allowed/);
    }
  });

  it("accepts public address literals", async () => {
    await expect(
      assertSafeWebhookUrl("https://8.8.8.8/hook", { resolver: publicResolver }),
    ).resolves.toBeInstanceOf(URL);
  });

  it("rejects a hostname when any resolved address is private", async () => {
    await expect(
      assertSafeWebhookUrl("https://hooks.example.com/wpay", {
        resolver: resolverReturning("93.184.216.34", "10.0.0.7"),
      }),
    ).rejects.toThrow(/private or reserved/);
  });

  it("rejects unresolvable hosts and hosts with no records", async () => {
    await expect(
      assertSafeWebhookUrl("https://missing.example.com/wpay", {
        resolver: async () => {
          throw new Error("ENOTFOUND");
        },
      }),
    ).rejects.toThrow(/could not be resolved/);
    await expect(
      assertSafeWebhookUrl("https://empty.example.com/wpay", {
        resolver: resolverReturning(),
      }),
    ).rejects.toThrow(/could not be resolved/);
  });

  it("classifies addresses consistently", () => {
    expect(isForbiddenAddress("127.0.0.1")).toBe(true);
    expect(isForbiddenAddress("10.0.0.1")).toBe(true);
    expect(isForbiddenAddress("192.168.0.1")).toBe(true);
    expect(isForbiddenAddress("::1")).toBe(true);
    expect(isForbiddenAddress("fd00::1")).toBe(true);
    expect(isForbiddenAddress("8.8.8.8")).toBe(false);
    expect(isForbiddenAddress("2606:4700:4700::1111")).toBe(false);
    expect(isForbiddenAddress("not-an-ip")).toBe(true);
  });
});

describe("pinned webhook delivery", () => {
  it("returns one validated address set per attempt", async () => {
    const target = await resolveWebhookTarget("https://hooks.example.com/wpay", {
      resolver: resolverReturning("93.184.216.34", "93.184.216.35", "93.184.216.34"),
    });
    expect(target.hostname).toBe("hooks.example.com");
    expect(target.addresses).toEqual([
      { address: "93.184.216.34", family: 4 },
      { address: "93.184.216.35", family: 4 },
    ]);
  });

  it("does not call the resolver again during a pinned request", async () => {
    const server = createServer((request, response) => {
      request.resume();
      request.on("end", () => {
        response.writeHead(200).end("ok");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    let calls = 0;
    const resolver: HostResolver = async () => {
      calls += 1;
      return [{ address: "127.0.0.1", family: 4 }];
    };
    try {
      const response = await postJsonWebhook(`http://hooks.example.com:${port}/hook`, {
        body: "{}",
        headers: {},
        timeoutMs: 2_000,
        resolver,
        allowPrivateTargets: true,
      });
      expect(response.ok).toBe(true);
      expect(response.status).toBe(200);
      expect(calls).toBe(1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("pins the first validated answer when a resolver changes between calls", async () => {
    let calls = 0;
    const resolver: HostResolver = async () => {
      calls += 1;
      // A second resolution would produce a different answer. The pinned
      // client must never ask the resolver again after validation.
      return calls === 1
        ? [{ address: "93.184.216.34", family: 4 }]
        : [{ address: "127.0.0.1", family: 4 }];
    };
    const target = await resolveWebhookTarget("https://hooks.example.com/wpay", { resolver });
    expect(target.addresses).toEqual([{ address: "93.184.216.34", family: 4 }]);
    expect(calls).toBe(1);
  });

  it("does not follow redirects returned by the destination", async () => {
    let hits = 0;
    const server = createServer((request, response) => {
      hits += 1;
      request.resume();
      request.on("end", () => {
        response.writeHead(302, { location: `http://127.0.0.1:${(server.address() as AddressInfo).port}/forbidden` });
        response.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      const response = await postJsonWebhook(`http://hooks.example.com:${port}/hook`, {
        body: "{}",
        headers: {},
        timeoutMs: 2_000,
        resolver: resolverReturning("127.0.0.1"),
        allowPrivateTargets: true,
      });
      expect(response).toEqual({ ok: false, status: 302 });
      expect(hits).toBe(1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
