import { describe, expect, it } from "vitest";
import { parseServerEnv, ServerEnvSchema } from "./index";

const base = {
  DATABASE_URL: "postgresql://wpay:secret@localhost:5432/wpay",
  JWT_SECRET: "test-secret-that-is-long-enough-for-validation",
};

function parse(overrides: Record<string, string | undefined>) {
  return parseServerEnv({ ...base, ...overrides }).env;
}

describe("runtime settings defaults", () => {
  it("uses the documented defaults", () => {
    const env = parse({});
    expect(env.LOGIN_MAX_ATTEMPTS).toBe(5);
    expect(env.LOGIN_LOCKOUT_MINUTES).toBe(15);
    expect(env.WEBHOOK_MAX_ATTEMPTS).toBe(6);
    expect(env.WEBHOOK_TIMEOUT_MS).toBe(5_000);
    expect(env.INDEXER_START_LEDGER).toBe(1);
    expect(env.INDEXER_BATCH_SIZE).toBe(100);
  });

  it("accepts valid custom values", () => {
    const env = parse({
      LOGIN_MAX_ATTEMPTS: "1000",
      LOGIN_LOCKOUT_MINUTES: "30",
      WEBHOOK_MAX_ATTEMPTS: "2",
      WEBHOOK_TIMEOUT_MS: "15000",
      INDEXER_START_LEDGER: "5698164",
      INDEXER_BATCH_SIZE: "200",
    });
    expect(env.LOGIN_MAX_ATTEMPTS).toBe(1_000);
    expect(env.LOGIN_LOCKOUT_MINUTES).toBe(30);
    expect(env.WEBHOOK_MAX_ATTEMPTS).toBe(2);
    expect(env.WEBHOOK_TIMEOUT_MS).toBe(15_000);
    expect(env.INDEXER_START_LEDGER).toBe(5_698_164);
    expect(env.INDEXER_BATCH_SIZE).toBe(200);
  });
});

describe("runtime setting validation", () => {
  const cases: [string, string][] = [
    ["LOGIN_MAX_ATTEMPTS", "-1"],
    ["LOGIN_MAX_ATTEMPTS", "0"],
    ["LOGIN_MAX_ATTEMPTS", "2.5"],
    ["LOGIN_MAX_ATTEMPTS", "abc"],
    ["LOGIN_MAX_ATTEMPTS", "1001"],
    ["LOGIN_LOCKOUT_MINUTES", "-5"],
    ["LOGIN_LOCKOUT_MINUTES", "0"],
    ["LOGIN_LOCKOUT_MINUTES", "1.5"],
    ["LOGIN_LOCKOUT_MINUTES", "abc"],
    ["WEBHOOK_MAX_ATTEMPTS", "0"],
    ["WEBHOOK_MAX_ATTEMPTS", "21"],
    ["WEBHOOK_MAX_ATTEMPTS", "not-a-number"],
    ["WEBHOOK_TIMEOUT_MS", "499"],
    ["WEBHOOK_TIMEOUT_MS", "30001"],
    ["WEBHOOK_TIMEOUT_MS", "abc"],
    ["INDEXER_START_LEDGER", "-1"],
    ["INDEXER_START_LEDGER", "1.5"],
    ["INDEXER_START_LEDGER", "abc"],
    ["INDEXER_BATCH_SIZE", "0"],
    ["INDEXER_BATCH_SIZE", "1.5"],
    ["INDEXER_BATCH_SIZE", "1001"],
    ["INDEXER_BATCH_SIZE", "abc"],
  ];

  it.each(cases)("rejects %s=%s", (name, value) => {
    const result = ServerEnvSchema.safeParse({ ...base, [name]: value });
    expect(result.success).toBe(false);
  });

  it("reports the variable name in the startup error", () => {
    expect(() => parseServerEnv({ ...base, INDEXER_BATCH_SIZE: "abc" })).toThrow(
      /INDEXER_BATCH_SIZE/,
    );
    expect(() => parseServerEnv({ ...base, LOGIN_MAX_ATTEMPTS: "-1" })).toThrow(
      /LOGIN_MAX_ATTEMPTS/,
    );
  });
});

const VALID_ACCOUNT = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const VALID_CONTRACT = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
const VALID_SECRET = "SAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB33V";

describe("Stellar network and endpoint validation", () => {
  const prodBase = {
    ...base,
    NODE_ENV: "production",
    STELLAR_NETWORK: "mainnet",
  };

  it("defaults STELLAR_NETWORK to testnet in development and test", () => {
    expect(parse({ NODE_ENV: "development" }).STELLAR_NETWORK).toBe("testnet");
    expect(parse({ NODE_ENV: "test" }).STELLAR_NETWORK).toBe("testnet");
  });

  it("requires an explicit STELLAR_NETWORK in production", () => {
    expect(() => parseServerEnv({ ...base, NODE_ENV: "production" })).toThrow(/STELLAR_NETWORK/);
    expect(() =>
      parseServerEnv({ ...base, NODE_ENV: "production", STELLAR_NETWORK: "" }),
    ).toThrow(/STELLAR_NETWORK/);
  });

  it("rejects insecure or placeholder Stellar RPC/Horizon URLs in production", () => {
    for (const field of ["STELLAR_RPC_URL", "STELLAR_HORIZON_URL"] as const) {
      expect(() =>
        parseServerEnv({ ...prodBase, [field]: "http://rpc.stellar.example.org" }),
      ).toThrow(new RegExp(`${field}.*https`));
      expect(() => parseServerEnv({ ...prodBase, [field]: "https://localhost:8000" })).toThrow(
        new RegExp(`${field}.*real public hostname`),
      );
      expect(() => parseServerEnv({ ...prodBase, [field]: "https://127.0.0.1:8000" })).toThrow(
        new RegExp(`${field}.*real public hostname`),
      );
      expect(() => parseServerEnv({ ...prodBase, [field]: "https://rpc.example" })).toThrow(
        new RegExp(`${field}.*real public hostname`),
      );
      expect(() => parseServerEnv({ ...prodBase, [field]: "https://rpc.example.com" })).toThrow(
        new RegExp(`${field}.*real public hostname`),
      );
    }
  });

  it("accepts valid HTTPS public RPC/Horizon overrides in production", () => {
    const parsed = parseServerEnv({
      ...prodBase,
      STELLAR_RPC_URL: "https://rpc.custom-provider.org",
      STELLAR_HORIZON_URL: "https://horizon.custom-provider.org",
    });
    expect(parsed.env.STELLAR_RPC_URL).toBe("https://rpc.custom-provider.org");
    expect(parsed.env.STELLAR_HORIZON_URL).toBe("https://horizon.custom-provider.org");
  });
});

describe("Stellar StrKey validation", () => {
  it("validates CONTRACT_*_ID format while allowing blank values", () => {
    expect(parseServerEnv({ ...base, CONTRACT_PAYMENT_ROUTER_ID: "" }).contracts).toEqual({});
    expect(
      parseServerEnv({ ...base, CONTRACT_PAYMENT_ROUTER_ID: VALID_CONTRACT }).contracts
        .paymentRouter,
    ).toBe(VALID_CONTRACT);

    for (const bad of ["C123", VALID_ACCOUNT, ` ${VALID_CONTRACT}`, `${VALID_CONTRACT} `, "placeholder"]) {
      expect(() =>
        parseServerEnv({ ...base, CONTRACT_PAYMENT_ROUTER_ID: bad }),
      ).toThrow(/CONTRACT_PAYMENT_ROUTER_ID/);
    }
  });

  it("requires G... account addresses for SETTLEMENT_OPERATOR_ADDRESS and ADMIN_ADDRESSES", () => {
    const ok = parseServerEnv({
      ...base,
      SETTLEMENT_OPERATOR_ADDRESS: VALID_ACCOUNT,
      ADMIN_ADDRESSES: `${VALID_ACCOUNT}, ${VALID_ACCOUNT}`,
    });
    expect(ok.env.SETTLEMENT_OPERATOR_ADDRESS).toBe(VALID_ACCOUNT);
    expect(ok.adminAddresses).toEqual([VALID_ACCOUNT, VALID_ACCOUNT]);

    expect(() =>
      parseServerEnv({ ...base, SETTLEMENT_OPERATOR_ADDRESS: VALID_CONTRACT }),
    ).toThrow(/SETTLEMENT_OPERATOR_ADDRESS/);
    expect(() =>
      parseServerEnv({ ...base, SETTLEMENT_OPERATOR_ADDRESS: "not-an-address" }),
    ).toThrow(/SETTLEMENT_OPERATOR_ADDRESS/);

    expect(() => parseServerEnv({ ...base, ADMIN_ADDRESSES: VALID_CONTRACT })).toThrow(
      /ADMIN_ADDRESSES/,
    );
    expect(() =>
      parseServerEnv({ ...base, ADMIN_ADDRESSES: `${VALID_ACCOUNT}, bad-entry` }),
    ).toThrow(/ADMIN_ADDRESSES/);
  });

  it("validates SOROBAN_SOURCE_SECRET shape without leaking the secret", () => {
    expect(parse({ SOROBAN_SOURCE_SECRET: VALID_SECRET }).SOROBAN_SOURCE_SECRET).toBe(
      VALID_SECRET,
    );

    const leaked = "S_SECRET_SHOULD_NOT_APPEAR_IN_ERROR";
    let caught: Error | undefined;
    try {
      parseServerEnv({ ...base, SOROBAN_SOURCE_SECRET: leaked });
    } catch (error) {
      caught = error as Error;
    }
    expect(caught?.message).toMatch(/SOROBAN_SOURCE_SECRET/);
    expect(caught?.message).not.toContain(leaked);
  });
});
