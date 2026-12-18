import {
  resolveRpcUrls,
  rpcResilienceFromEnv,
  type ContractIds,
  type NetworkConfig,
  type RpcEnv,
  type ServerEnv,
} from "@wpay/config";
import type { IndexerOptions } from "./indexer";

export type IndexerEnv = Pick<
  ServerEnv,
  "STELLAR_RPC_URL" | "INDEXER_START_LEDGER" | "INDEXER_BATCH_SIZE"
> &
  RpcEnv;

/** Builds validated indexer options from the shared server config. */
export function buildIndexerOptions(
  env: IndexerEnv,
  contracts: ContractIds,
  network: NetworkConfig,
): IndexerOptions {
  const rpcUrls = resolveRpcUrls(env, network);
  return {
    rpcUrl: rpcUrls[0] ?? env.STELLAR_RPC_URL ?? network.rpcUrl,
    rpcUrls: rpcUrls.length > 0 ? rpcUrls : [network.rpcUrl],
    rpc: rpcResilienceFromEnv(env),
    contracts,
    startLedger: env.INDEXER_START_LEDGER,
    batchSize: env.INDEXER_BATCH_SIZE,
  };
}
