import { readFileSync } from "node:fs";
import { Keypair } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { clampPageSize } from "@wpay/config";
import { loadConfig } from "./config";

function configFromYaml(source: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of source.split(/\r?\n/)) {
    const match = line.match(/^\s{2}([A-Z][A-Z0-9_]*):\s*"?([^"#]*?)"?\s*$/);
    if (match) values[match[1]!] = match[2]!;
  }
  return values;
}

const base = {
  NODE_ENV: "production",
  DATABASE_URL: "postgresql://wpay:secret@db:5432/wpay",
  JWT_SECRET: "test-secret-that-is-long-enough-for-validation",
  AUTH_EMAIL_API_KEY: "re_test_email_provider_key",
  AUTH_EMAIL_FROM: "auth@wpay.test",
  WEBHOOK_SECRET_ENCRYPTION_KEY: "a".repeat(64),
  WEBHOOK_SECRET_KEY_VERSION: "v1",
  REDIS_URL: "rediss://redis.internal:6379",
  API_PUBLIC_URL: "https://api.wpay.test",
  WEB_PUBLIC_URL: "https://wpay.test",
  STELLAR_NETWORK: "testnet",
};

describe("production config", () => {
  it("fails closed without webhook secret encryption", () => {
    expect(() =>
      loadConfig({ ...base, WEBHOOK_SECRET_ENCRYPTION_KEY: undefined }),
    ).toThrow(/WEBHOOK_SECRET_ENCRYPTION_KEY is required/);
  });

  it("requires distinct version metadata when retaining a previous encryption key", () => {
    expect(() =>
      loadConfig({
        ...base,
        WEBHOOK_SECRET_PREVIOUS_ENCRYPTION_KEY: "b".repeat(64),
      }),
    ).toThrow(/WEBHOOK_SECRET_PREVIOUS_KEY_VERSION/);
    expect(() =>
      loadConfig({
        ...base,
        WEBHOOK_SECRET_PREVIOUS_ENCRYPTION_KEY: "b".repeat(64),
        WEBHOOK_SECRET_PREVIOUS_KEY_VERSION: "v1",
      }),
    ).toThrow(/different previous key/);
  });

  it("fails closed without Redis", () => {
    expect(() => loadConfig({ ...base, REDIS_URL: undefined })).toThrow(/REDIS_URL is required/);
  });

  it("allows an explicit single-replica override", () => {
    const config = loadConfig({
      ...base,
      REDIS_URL: undefined,
      ALLOW_IN_MEMORY_RATE_LIMIT: "1",
    });
    expect(config.env.ALLOW_IN_MEMORY_RATE_LIMIT).toBe("1");
  });

  it("rejects plaintext public URLs", () => {
    expect(() => loadConfig({ ...base, API_PUBLIC_URL: "http://api.wpay.test" })).toThrow(
      /must use https/,
    );
  });

  it("rejects placeholder hostnames and secrets", () => {
    expect(() => loadConfig({ ...base, API_PUBLIC_URL: "https://api.example.com" })).toThrow(
      /real public hostname/,
    );
    expect(() =>
      loadConfig({ ...base, JWT_SECRET: "replace-with-at-least-32-random-characters" }),
    ).toThrow(/placeholder/);
  });

  it("accepts the committed sample production references with real secrets", () => {
    const plain = configFromYaml(
      readFileSync(new URL("../../../k8s/configmap.yaml", import.meta.url), "utf8"),
    );
    expect(() => loadConfig({ ...base, ...plain })).not.toThrow();

    const sample = configFromYaml(
      readFileSync(new URL("../../../helm/wpay/values-production.yaml", import.meta.url), "utf8"),
    );
    expect(() => loadConfig({ ...base, ...sample })).not.toThrow();

    const defaults = configFromYaml(
      readFileSync(new URL("../../../helm/wpay/values.yaml", import.meta.url), "utf8"),
    );
    expect(() => loadConfig({ ...base, ...defaults })).toThrow(/real public hostname/);
  });

  it("defaults browser cookies to Secure and SameSite=None in production", () => {
    const config = loadConfig(base);
    expect(config.cookies).toEqual({
      secure: true,
      sameSite: "none",
      domain: undefined,
    });
  });

  it("keeps development cookies usable over http", () => {
    const config = loadConfig({ ...base, NODE_ENV: "development", REDIS_URL: undefined });
    expect(config.cookies).toEqual({
      secure: false,
      sameSite: "lax",
      domain: undefined,
    });
  });

  it("uses a 60s rate-limit window by default and allows shortening it for tests", () => {
    const config = loadConfig(base);
    expect(config.env.RATE_LIMIT_WINDOW_MS).toBe(60_000);
    const custom = loadConfig({ ...base, RATE_LIMIT_WINDOW_MS: "4000" });
    expect(custom.env.RATE_LIMIT_WINDOW_MS).toBe(4000);
  });

  it("requires an explicit STELLAR_NETWORK in production while defaulting in development", () => {
    expect(() => loadConfig({ ...base, STELLAR_NETWORK: undefined })).toThrow(/STELLAR_NETWORK/);
    const dev = loadConfig({
      ...base,
      NODE_ENV: "development",
      REDIS_URL: undefined,
      STELLAR_NETWORK: undefined,
    });
    expect(dev.network.name).toBe("testnet");
  });

  it("resolves canonical passphrases and default endpoints for each Stellar network", () => {
    const testnet = loadConfig({ ...base, STELLAR_NETWORK: "testnet" });
    expect(testnet.network.networkPassphrase).toBe("Test SDF Network ; September 2015");
    expect(testnet.env.STELLAR_RPC_URL).toBe("https://soroban-testnet.stellar.org");
    expect(testnet.env.STELLAR_HORIZON_URL).toBe("https://horizon-testnet.stellar.org");

    const futurenet = loadConfig({ ...base, STELLAR_NETWORK: "futurenet" });
    expect(futurenet.network.networkPassphrase).toBe("Test SDF Future Network ; October 2022");
    expect(futurenet.env.STELLAR_RPC_URL).toBe("https://rpc-futurenet.stellar.org");
    expect(futurenet.env.STELLAR_HORIZON_URL).toBe("https://horizon-futurenet.stellar.org");

    const mainnet = loadConfig({ ...base, STELLAR_NETWORK: "mainnet" });
    expect(mainnet.network.networkPassphrase).toBe("Public Global Stellar Network ; September 2015");
    expect(mainnet.env.STELLAR_RPC_URL).toBe("https://soroban-rpc.stellar.org");
    expect(mainnet.env.STELLAR_HORIZON_URL).toBe("https://horizon.stellar.org");
  });

  it("rejects insecure or placeholder Stellar RPC/Horizon overrides in production", () => {
    expect(() =>
      loadConfig({ ...base, STELLAR_RPC_URL: "http://rpc.wpay.test" }),
    ).toThrow(/STELLAR_RPC_URL.*https/);
    expect(() =>
      loadConfig({ ...base, STELLAR_HORIZON_URL: "https://localhost:8000" }),
    ).toThrow(/STELLAR_HORIZON_URL.*real public hostname/);
    expect(() =>
      loadConfig({ ...base, STELLAR_RPC_URL: "https://rpc.example.com" }),
    ).toThrow(/STELLAR_RPC_URL.*real public hostname/);
  });

  it("validates contract IDs, account addresses, and secret seeds at config load", () => {
    const validAccount = Keypair.random().publicKey();
    const validSecret = Keypair.random().secret();
    const validContract = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";

    const ok = loadConfig({
      ...base,
      CONTRACT_PAYMENT_ROUTER_ID: validContract,
      SETTLEMENT_OPERATOR_ADDRESS: validAccount,
      ADMIN_ADDRESSES: validAccount,
      SOROBAN_SOURCE_SECRET: validSecret,
    });
    expect(ok.contracts.paymentRouter).toBe(validContract);
    expect(ok.sorobanSourceSecret).toBe(validSecret);

    expect(() =>
      loadConfig({ ...base, CONTRACT_PAYMENT_ROUTER_ID: validAccount }),
    ).toThrow(/CONTRACT_PAYMENT_ROUTER_ID/);
    expect(() =>
      loadConfig({ ...base, SETTLEMENT_OPERATOR_ADDRESS: validContract }),
    ).toThrow(/SETTLEMENT_OPERATOR_ADDRESS/);
    expect(() =>
      loadConfig({ ...base, ADMIN_ADDRESSES: validContract }),
    ).toThrow(/ADMIN_ADDRESSES/);

    const badChecksumSecret = `S${"A".repeat(55)}`;
    let caught: Error | undefined;
    try {
      loadConfig({ ...base, SOROBAN_SOURCE_SECRET: badChecksumSecret });
    } catch (error) {
      caught = error as Error;
    }
    expect(caught?.message).toMatch(/SOROBAN_SOURCE_SECRET/);
    expect(caught?.message).not.toContain(badChecksumSecret);
  });
});

describe("page size bounds", () => {
  it("clamps limits to the supported page range", () => {
    expect(clampPageSize(undefined)).toBe(20);
    expect(clampPageSize(Number.NaN)).toBe(20);
    expect(clampPageSize(0)).toBe(20);
    expect(clampPageSize(-50)).toBe(1);
    expect(clampPageSize(2.9)).toBe(2);
    expect(clampPageSize(500)).toBe(100);
  });
});

describe("additional production validation", () => {
  it("validates RPC and fallback URL lists and accepts explicit endpoints", () => {
    const config = loadConfig({
      ...base,
      STELLAR_RPC_URL: "https://rpc.wpay.test",
      STELLAR_HORIZON_URL: "https://horizon.wpay.test",
      STELLAR_RPC_URLS: "https://rpc1.wpay.test,https://rpc2.wpay.test",
      STELLAR_RPC_FALLBACK_URLS: "https://rpc3.wpay.test",
    });
    expect(config.env.STELLAR_RPC_URLS).toContain("https://rpc1.wpay.test");
    expect(() =>
      loadConfig({ ...base, STELLAR_RPC_URLS: "http://rpc1.wpay.test" }),
    ).toThrow(/STELLAR_RPC_URLS/);
    expect(() =>
      loadConfig({ ...base, STELLAR_RPC_FALLBACK_URLS: "https://rpc.example.com" }),
    ).toThrow(/STELLAR_RPC_FALLBACK_URLS/);
  });

  it("requires both email delivery settings in production", () => {
    expect(() => loadConfig({ ...base, AUTH_EMAIL_API_KEY: undefined })).toThrow(
      /AUTH_EMAIL_API_KEY and AUTH_EMAIL_FROM/,
    );
    expect(() => loadConfig({ ...base, AUTH_EMAIL_FROM: undefined })).toThrow(
      /AUTH_EMAIL_API_KEY and AUTH_EMAIL_FROM/,
    );
  });
});
