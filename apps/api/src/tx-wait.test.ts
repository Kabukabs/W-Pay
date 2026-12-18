import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { MAX_TX_WAIT_MS, MIN_TX_WAIT_MS, SERVERLESS_MAX_DURATION_MS, txWaitMs } from "./tx-wait";

describe("txWaitMs", () => {
  it("defaults to the ceiling", () => {
    expect(txWaitMs({})).toBe(MAX_TX_WAIT_MS);
    expect(txWaitMs({ SOROBAN_TX_WAIT_MS: "" })).toBe(MAX_TX_WAIT_MS);
    expect(txWaitMs({ SOROBAN_TX_WAIT_MS: "soon" })).toBe(MAX_TX_WAIT_MS);
  });

  it("honours a shorter configured wait", () => {
    expect(txWaitMs({ SOROBAN_TX_WAIT_MS: "8000" })).toBe(8_000);
  });

  it("clamps to the allowed range", () => {
    expect(txWaitMs({ SOROBAN_TX_WAIT_MS: "60000" })).toBe(MAX_TX_WAIT_MS);
    expect(txWaitMs({ SOROBAN_TX_WAIT_MS: "5" })).toBe(MIN_TX_WAIT_MS);
  });

  it("stays below the function duration in vercel.json", () => {
    const vercel = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8")) as {
      functions: Record<string, { maxDuration: number }>;
    };
    const maxDuration = vercel.functions["api/index.ts"]!.maxDuration * 1000;
    expect(maxDuration).toBe(SERVERLESS_MAX_DURATION_MS);
    expect(MAX_TX_WAIT_MS).toBeLessThan(maxDuration);
  });
});
