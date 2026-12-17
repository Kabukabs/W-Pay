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
