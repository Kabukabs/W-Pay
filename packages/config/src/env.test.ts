import { describe, expect, it } from "vitest";
import {
  DEFAULT_RPC_RESILIENCE,
  parseRpcUrlList,
  parseServerEnv,
  resolveRpcUrls,
  rpcResilienceFromEnv,
  ServerEnvSchema,
} from "./index";

const base = {
  DATABASE_URL: "postgresql://wpay:secret@localhost:5432/wpay",
  JWT_SECRET: "test-secret-that-is-long-enough-for-validation",
};

const VALID_ACCOUNT = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const VALID_CONTRACT = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
const VALID_SECRET = "SAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB33V";

function parse(overrides: Record<string, string | undefined>) {
  return parseServerEnv({ ...base, ...overrides }).env;
}

describe("runtime settings defaults", () => {
  it("uses the documented defaults", () => {
    const env = parse({});
    expect(env.LOGIN_MAX_ATTEMPTS).toBe(5);
    expect(env.LOGIN_LOCKOUT_MINUTES).toBe(15);
    expect(env.EMAIL_VERIFICATION_REQUIRED).toBe(false);
    expect(env.PASSWORD_RESET_TOKEN_TTL_MINUTES).toBe(30);
    expect(env.EMAIL_VERIFICATION_TOKEN_TTL_HOURS).toBe(24);
    expect(env.WEBHOOK_MAX_ATTEMPTS).toBe(6);
    expect(env.WEBHOOK_TIMEOUT_MS).toBe(5_000);
    expect(env.WEBHOOK_SECRET_KEY_VERSION).toBe("v1");
    expect(env.WEBHOOK_SECRET_ROTATION_GRACE_HOURS).toBe(24);
    expect(env.RETENTION_DRY_RUN).toBe("0");
    expect(env.RETENTION_BATCH_SIZE).toBe(250);
    expect(env.RETENTION_MAX_BATCHES_PER_RUN).toBe(4);
    expect(env.WALLET_NONCE_RETENTION_DAYS).toBe(1);
    expect(env.ACCOUNT_TOKEN_RETENTION_DAYS).toBe(30);
    expect(env.IDEMPOTENCY_KEY_RETENTION_DAYS).toBe(1);
    expect(env.REFRESH_TOKEN_RETENTION_DAYS).toBe(30);
    expect(env.WEBHOOK_DELIVERY_RETENTION_DAYS).toBe(90);
    expect(env.WEBHOOK_FAILED_DELIVERY_RETENTION_DAYS).toBe(365);
    expect(env.NOTIFICATION_READ_RETENTION_DAYS).toBe(180);
    expect(env.INDEXER_FAILURE_RETENTION_DAYS).toBe(90);
    expect(env.INDEXED_EVENT_ARCHIVE_AFTER_DAYS).toBe(365);
    expect(env.INDEXER_START_LEDGER).toBe(1);
    expect(env.INDEXER_BATCH_SIZE).toBe(100);
    expect(rpcResilienceFromEnv(env)).toEqual(DEFAULT_RPC_RESILIENCE);
    expect(env.STELLAR_RPC_TIMEOUT_MS).toBe(5_000);
    expect(env.STELLAR_RPC_MAX_ATTEMPTS).toBe(3);
    expect(env.STELLAR_RPC_BACKOFF_MS).toBe(200);
    expect(env.STELLAR_RPC_MAX_BACKOFF_MS).toBe(2_000);
    expect(env.STELLAR_RPC_CIRCUIT_FAILURE_THRESHOLD).toBe(3);
    expect(env.STELLAR_RPC_CIRCUIT_COOLDOWN_MS).toBe(30_000);
  });

  it("accepts valid custom values", () => {
    const env = parse({
      LOGIN_MAX_ATTEMPTS: "1000",
      LOGIN_LOCKOUT_MINUTES: "30",
      EMAIL_VERIFICATION_REQUIRED: "true",
      PASSWORD_RESET_TOKEN_TTL_MINUTES: "45",
      EMAIL_VERIFICATION_TOKEN_TTL_HOURS: "48",
      WEBHOOK_MAX_ATTEMPTS: "2",
      WEBHOOK_TIMEOUT_MS: "15000",
      WEBHOOK_SECRET_ENCRYPTION_KEY: "a".repeat(64),
      WEBHOOK_SECRET_KEY_VERSION: "rotation_2",
      WEBHOOK_SECRET_PREVIOUS_ENCRYPTION_KEY: "b".repeat(64),
      WEBHOOK_SECRET_PREVIOUS_KEY_VERSION: "rotation_1",
      WEBHOOK_SECRET_ROTATION_GRACE_HOURS: "48",
      RETENTION_DRY_RUN: "1",
      RETENTION_BATCH_SIZE: "100",
      RETENTION_MAX_BATCHES_PER_RUN: "10",
      WALLET_NONCE_RETENTION_DAYS: "2",
      ACCOUNT_TOKEN_RETENTION_DAYS: "60",
      IDEMPOTENCY_KEY_RETENTION_DAYS: "3",
      REFRESH_TOKEN_RETENTION_DAYS: "45",
      WEBHOOK_DELIVERY_RETENTION_DAYS: "120",
      WEBHOOK_FAILED_DELIVERY_RETENTION_DAYS: "730",
      NOTIFICATION_READ_RETENTION_DAYS: "60",
      INDEXER_FAILURE_RETENTION_DAYS: "180",
      INDEXED_EVENT_ARCHIVE_AFTER_DAYS: "730",
      INDEXER_START_LEDGER: "5698164",
      INDEXER_BATCH_SIZE: "200",
      STELLAR_RPC_TIMEOUT_MS: "12000",
      STELLAR_RPC_MAX_ATTEMPTS: "5",
      STELLAR_RPC_BACKOFF_MS: "500",
      STELLAR_RPC_MAX_BACKOFF_MS: "8000",
      STELLAR_RPC_CIRCUIT_FAILURE_THRESHOLD: "7",
      STELLAR_RPC_CIRCUIT_COOLDOWN_MS: "45000",
    });
    expect(env.LOGIN_MAX_ATTEMPTS).toBe(1_000);
    expect(env.LOGIN_LOCKOUT_MINUTES).toBe(30);
    expect(env.EMAIL_VERIFICATION_REQUIRED).toBe(true);
    expect(env.PASSWORD_RESET_TOKEN_TTL_MINUTES).toBe(45);
    expect(env.EMAIL_VERIFICATION_TOKEN_TTL_HOURS).toBe(48);
    expect(env.WEBHOOK_MAX_ATTEMPTS).toBe(2);
    expect(env.WEBHOOK_TIMEOUT_MS).toBe(15_000);
    expect(env.WEBHOOK_SECRET_ENCRYPTION_KEY).toBe("a".repeat(64));
    expect(env.WEBHOOK_SECRET_KEY_VERSION).toBe("rotation_2");
    expect(env.WEBHOOK_SECRET_PREVIOUS_KEY_VERSION).toBe("rotation_1");
    expect(env.WEBHOOK_SECRET_ROTATION_GRACE_HOURS).toBe(48);
    expect(env.RETENTION_DRY_RUN).toBe("1");
    expect(env.RETENTION_BATCH_SIZE).toBe(100);
    expect(env.RETENTION_MAX_BATCHES_PER_RUN).toBe(10);
    expect(env.WALLET_NONCE_RETENTION_DAYS).toBe(2);
    expect(env.ACCOUNT_TOKEN_RETENTION_DAYS).toBe(60);
    expect(env.IDEMPOTENCY_KEY_RETENTION_DAYS).toBe(3);
    expect(env.REFRESH_TOKEN_RETENTION_DAYS).toBe(45);
    expect(env.WEBHOOK_DELIVERY_RETENTION_DAYS).toBe(120);
    expect(env.WEBHOOK_FAILED_DELIVERY_RETENTION_DAYS).toBe(730);
    expect(env.NOTIFICATION_READ_RETENTION_DAYS).toBe(60);
    expect(env.INDEXER_FAILURE_RETENTION_DAYS).toBe(180);
    expect(env.INDEXED_EVENT_ARCHIVE_AFTER_DAYS).toBe(730);
    expect(env.INDEXER_START_LEDGER).toBe(5_698_164);
    expect(env.INDEXER_BATCH_SIZE).toBe(200);
    expect(rpcResilienceFromEnv(env)).toEqual({
      timeoutMs: 12_000,
      maxAttempts: 5,
      backoffBaseMs: 500,
      backoffMaxMs: 8_000,
      circuitFailureThreshold: 7,
      circuitCooldownMs: 45_000,
    });
  });
});

describe("runtime setting validation", () => {
  const cases: [string, string][] = [
    ["EMAIL_VERIFICATION_REQUIRED", "yes"],
    ["PASSWORD_RESET_TOKEN_TTL_MINUTES", "4"],
    ["PASSWORD_RESET_TOKEN_TTL_MINUTES", "121"],
    ["EMAIL_VERIFICATION_TOKEN_TTL_HOURS", "0"],
    ["ACCOUNT_TOKEN_RETENTION_DAYS", "0"],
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
    ["WEBHOOK_SECRET_ENCRYPTION_KEY", "short"],
    ["WEBHOOK_SECRET_PREVIOUS_ENCRYPTION_KEY", "invalid"],
    ["WEBHOOK_SECRET_KEY_VERSION", "version with spaces"],
    ["WEBHOOK_SECRET_ROTATION_GRACE_HOURS", "0"],
    ["WEBHOOK_SECRET_ROTATION_GRACE_HOURS", "169"],
    ["RETENTION_DRY_RUN", "true"],
    ["RETENTION_BATCH_SIZE", "0"],
    ["RETENTION_BATCH_SIZE", "1001"],
    ["RETENTION_MAX_BATCHES_PER_RUN", "21"],
    ["WALLET_NONCE_RETENTION_DAYS", "0"],
    ["IDEMPOTENCY_KEY_RETENTION_DAYS", "3651"],
    ["REFRESH_TOKEN_RETENTION_DAYS", "1.5"],
    ["WEBHOOK_DELIVERY_RETENTION_DAYS", "abc"],
    ["WEBHOOK_FAILED_DELIVERY_RETENTION_DAYS", "0"],
    ["NOTIFICATION_READ_RETENTION_DAYS", "3651"],
    ["INDEXER_FAILURE_RETENTION_DAYS", "-1"],
    ["INDEXED_EVENT_ARCHIVE_AFTER_DAYS", "3651"],
    ["INDEXER_START_LEDGER", "-1"],
    ["INDEXER_START_LEDGER", "1.5"],
    ["INDEXER_START_LEDGER", "abc"],
    ["INDEXER_BATCH_SIZE", "0"],
    ["INDEXER_BATCH_SIZE", "1.5"],
    ["INDEXER_BATCH_SIZE", "1001"],
    ["INDEXER_BATCH_SIZE", "abc"],
    ["STELLAR_RPC_TIMEOUT_MS", "0"],
    ["STELLAR_RPC_TIMEOUT_MS", "120001"],
    ["STELLAR_RPC_TIMEOUT_MS", "1.5"],
    ["STELLAR_RPC_TIMEOUT_MS", "abc"],
    ["STELLAR_RPC_MAX_ATTEMPTS", "0"],
    ["STELLAR_RPC_MAX_ATTEMPTS", "21"],
    ["STELLAR_RPC_MAX_ATTEMPTS", "2.5"],
    ["STELLAR_RPC_BACKOFF_MS", "-1"],
    ["STELLAR_RPC_BACKOFF_MS", "30001"],
    ["STELLAR_RPC_MAX_BACKOFF_MS", "-1"],
    ["STELLAR_RPC_MAX_BACKOFF_MS", "120001"],
    ["STELLAR_RPC_CIRCUIT_FAILURE_THRESHOLD", "0"],
    ["STELLAR_RPC_CIRCUIT_FAILURE_THRESHOLD", "101"],
    ["STELLAR_RPC_CIRCUIT_COOLDOWN_MS", "99"],
    ["STELLAR_RPC_CIRCUIT_COOLDOWN_MS", "600001"],
    ["STELLAR_RPC_URLS", "not-a-url"],
    ["STELLAR_RPC_URLS", "https://ok.example,ftp://bad.example"],
    ["STELLAR_RPC_FALLBACK_URLS", "https://ok.example,not-a-url"],
  ];

  it.each(cases)("rejects %s=%s", (name, value) => {
    const result = ServerEnvSchema.safeParse({ ...base, [name]: value });
    expect(result.success).toBe(false);
  });

  it("treats blank optional secrets and email settings as unset", () => {
    const env = parse({
      AUTH_EMAIL_API_KEY: "",
      AUTH_EMAIL_FROM: "",
      WEBHOOK_SECRET_ENCRYPTION_KEY: "",
      WEBHOOK_SECRET_PREVIOUS_ENCRYPTION_KEY: "",
      WEBHOOK_SECRET_PREVIOUS_KEY_VERSION: "",
    });
    expect(env.AUTH_EMAIL_API_KEY).toBeUndefined();
    expect(env.AUTH_EMAIL_FROM).toBeUndefined();
    expect(env.WEBHOOK_SECRET_ENCRYPTION_KEY).toBeUndefined();
    expect(env.WEBHOOK_SECRET_PREVIOUS_ENCRYPTION_KEY).toBeUndefined();
    expect(env.WEBHOOK_SECRET_PREVIOUS_KEY_VERSION).toBeUndefined();
  });

  it("validates settlement automation operator requirements", () => {
    expect(() => parseServerEnv({ ...base, SETTLEMENT_AUTOMATION: "prepare" })).toThrow(
      /requires SOROBAN_SOURCE_SECRET or SETTLEMENT_OPERATOR_ADDRESS/,
    );
    expect(
      parse({
        SETTLEMENT_AUTOMATION: "prepare",
        SETTLEMENT_OPERATOR_ADDRESS: VALID_ACCOUNT,
      }).SETTLEMENT_AUTOMATION,
    ).toBe("prepare");
    expect(() =>
      parseServerEnv({
        ...base,
        SETTLEMENT_AUTOMATION: "execute",
        SETTLEMENT_OPERATOR_ADDRESS: VALID_ACCOUNT,
      }),
    ).toThrow(/requires a dedicated SOROBAN_SOURCE_SECRET/);
    expect(
      parse({
        SETTLEMENT_AUTOMATION: "execute",
        SOROBAN_SOURCE_SECRET: VALID_SECRET,
      }).SETTLEMENT_AUTOMATION,
    ).toBe("execute");
  });

  it("maps empty resilience overrides to documented defaults", () => {
    expect(rpcResilienceFromEnv({})).toEqual(DEFAULT_RPC_RESILIENCE);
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

describe("multi-endpoint Stellar RPC configuration", () => {
  it("parses comma-separated, whitespace-separated and JSON array URL lists", () => {
    expect(parseRpcUrlList("https://a.example, https://b.example")).toEqual([
      "https://a.example",
      "https://b.example",
    ]);
    expect(parseRpcUrlList("https://a.example\nhttps://b.example")).toEqual([
      "https://a.example",
      "https://b.example",
    ]);
    expect(parseRpcUrlList('["https://a.example", "https://b.example"]')).toEqual([
      "https://a.example",
      "https://b.example",
    ]);
    expect(parseRpcUrlList(undefined)).toEqual([]);
    expect(parseRpcUrlList("  ")).toEqual([]);
    expect(parseRpcUrlList("[not-json")).toEqual(["[not-json"]);
    expect(() => parseServerEnv({ ...base, STELLAR_RPC_URLS: "[]" })).toThrow(/STELLAR_RPC_URLS/);
  });

  it("prefers STELLAR_RPC_URLS, appends fallback URLs, deduplicates and falls back to the network default", () => {
    const network = { rpcUrl: "https://testnet-default.example" };
    expect(resolveRpcUrls({}, network)).toEqual(["https://testnet-default.example"]);
    expect(resolveRpcUrls({})).toEqual([]);
    expect(resolveRpcUrls({ STELLAR_RPC_URL: "https://primary.example" }, network)).toEqual([
      "https://primary.example",
    ]);
    expect(
      resolveRpcUrls(
        {
          STELLAR_RPC_URLS: "https://a.example,https://b.example",
          STELLAR_RPC_URL: "https://ignored-primary.example",
          STELLAR_RPC_FALLBACK_URLS: "https://b.example,https://fallback.example",
        },
        network,
      ),
    ).toEqual(["https://a.example", "https://b.example", "https://fallback.example"]);
    expect(
      resolveRpcUrls(
        {
          STELLAR_RPC_URL: "https://primary.example",
          STELLAR_RPC_FALLBACK_URLS: "https://fallback.example",
        },
        "https://testnet-default.example",
      ),
    ).toEqual(["https://primary.example", "https://fallback.example"]);
  });

  it("accepts validated multi-endpoint lists in production and rejects insecure entries", () => {
    const production = { ...base, NODE_ENV: "production", STELLAR_NETWORK: "mainnet" };
    const parsed = parseServerEnv({
      ...production,
      STELLAR_RPC_URLS: "https://rpc-a.custom-provider.org, https://rpc-b.custom-provider.org",
      STELLAR_RPC_FALLBACK_URLS: "https://rpc-c.custom-provider.org",
    });
    expect(parsed.env.STELLAR_RPC_URLS).toBe(
      "https://rpc-a.custom-provider.org, https://rpc-b.custom-provider.org",
    );
    expect(parsed.env.STELLAR_RPC_FALLBACK_URLS).toBe("https://rpc-c.custom-provider.org");

    expect(() =>
      parseServerEnv({
        ...production,
        STELLAR_RPC_URLS: "https://rpc-a.custom-provider.org,http://rpc-b.custom-provider.org",
      }),
    ).toThrow(/STELLAR_RPC_URLS.*https/);
    expect(() =>
      parseServerEnv({
        ...production,
        STELLAR_RPC_FALLBACK_URLS: "https://localhost:8000",
      }),
    ).toThrow(/STELLAR_RPC_FALLBACK_URLS.*real public hostname/);
    expect(() => parseServerEnv({ ...base, STELLAR_RPC_URLS: "not-a-url" })).toThrow(
      /STELLAR_RPC_URLS/,
    );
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
