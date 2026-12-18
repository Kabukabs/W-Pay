import { describe, expect, it } from "vitest";
import { networkConfig } from "@wpay/config";
import { buildIndexerOptions } from "./runtime-config";

const network = networkConfig("testnet");

describe("buildIndexerOptions", () => {
  it("propagates validated start ledger, batch size and RPC URL", () => {
    const options = buildIndexerOptions(
      {
        STELLAR_RPC_URL: "https://rpc.example",
        INDEXER_START_LEDGER: 5_698_164,
        INDEXER_BATCH_SIZE: 200,
      },
      { paymentRouter: "C_PAYMENT" },
      network,
    );
    expect(options).toEqual({
      rpcUrl: "https://rpc.example",
      rpcUrls: ["https://rpc.example"],
      rpc: {
        timeoutMs: 5_000,
        maxAttempts: 3,
        backoffBaseMs: 200,
        backoffMaxMs: 2_000,
        circuitFailureThreshold: 3,
        circuitCooldownMs: 30_000,
      },
      contracts: { paymentRouter: "C_PAYMENT" },
      startLedger: 5_698_164,
      batchSize: 200,
    });
  });

  it("falls back to the network RPC URL when none is configured", () => {
    const options = buildIndexerOptions(
      { INDEXER_START_LEDGER: 1, INDEXER_BATCH_SIZE: 100 },
      {},
      network,
    );
    expect(options.rpcUrl).toBe(network.rpcUrl);
  });
});
