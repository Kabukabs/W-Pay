import type { ContractIds, NetworkConfig, ServerEnv } from "@wpay/config";
import type { IndexerOptions } from "./indexer";

export type IndexerEnv = Pick<
  ServerEnv,
  "STELLAR_RPC_URL" | "INDEXER_START_LEDGER" | "INDEXER_BATCH_SIZE"
>;

/** Builds validated indexer options from the shared server config. */
export function buildIndexerOptions(
  env: IndexerEnv,
  contracts: ContractIds,
  network: NetworkConfig,
): IndexerOptions {
  return {
    rpcUrl: env.STELLAR_RPC_URL ?? network.rpcUrl,
    contracts,
    startLedger: env.INDEXER_START_LEDGER,
    batchSize: env.INDEXER_BATCH_SIZE,
  };
}
