import { StrKey } from "@stellar/stellar-sdk";
import {
  assertPublicHttps,
  networkConfig,
  parseRpcUrlList,
  parseServerEnv,
  resolveRpcUrls,
  rpcResilienceFromEnv,
  type ContractIds,
  type NetworkConfig,
  type RpcResilienceSettings,
  type ServerEnv,
} from "@wpay/config";

export const APP_CONFIG = Symbol("APP_CONFIG");

export type CookieSameSite = "lax" | "strict" | "none";

export interface CookieConfig {
  secure: boolean;
  sameSite: CookieSameSite;
  domain?: string;
}

export interface AppConfig {
  env: ServerEnv;
  contracts: ContractIds;
  adminAddresses: string[];
  network: NetworkConfig;
  cookies: CookieConfig;
  sorobanSourceSecret?: string;
  rpcUrls: string[];
  rpc: RpcResilienceSettings;
}

/**
 * Production fails closed instead of silently degrading. A missing Redis URL,
 * placeholder hostnames or a development JWT secret stop the process at boot.
 */
export function assertProductionConfig(env: ServerEnv): void {
  if (env.NODE_ENV !== "production") return;
  assertPublicHttps("API_PUBLIC_URL", env.API_PUBLIC_URL);
  assertPublicHttps("WEB_PUBLIC_URL", env.WEB_PUBLIC_URL);
  if (env.STELLAR_RPC_URL) assertPublicHttps("STELLAR_RPC_URL", env.STELLAR_RPC_URL);
  for (const url of parseRpcUrlList(env.STELLAR_RPC_URLS)) {
    assertPublicHttps("STELLAR_RPC_URLS", url);
  }
  for (const url of parseRpcUrlList(env.STELLAR_RPC_FALLBACK_URLS)) {
    assertPublicHttps("STELLAR_RPC_FALLBACK_URLS", url);
  }
  if (env.STELLAR_HORIZON_URL) assertPublicHttps("STELLAR_HORIZON_URL", env.STELLAR_HORIZON_URL);
  for (const origin of (env.CORS_ORIGINS ?? "").split(",")) {
    const trimmed = origin.trim();
    if (trimmed) assertPublicHttps("CORS_ORIGINS", trimmed);
  }
  if (/replace-with|changeme|change-me|your-jwt|example/i.test(env.JWT_SECRET)) {
    throw new Error("JWT_SECRET still contains a placeholder value");
  }
  if (!env.WEBHOOK_SECRET_ENCRYPTION_KEY) {
    throw new Error("WEBHOOK_SECRET_ENCRYPTION_KEY is required in production");
  }
  if (!env.AUTH_EMAIL_API_KEY || !env.AUTH_EMAIL_FROM) {
    throw new Error("AUTH_EMAIL_API_KEY and AUTH_EMAIL_FROM are required in production");
  }
  if (
    env.WEBHOOK_SECRET_PREVIOUS_ENCRYPTION_KEY &&
    (!env.WEBHOOK_SECRET_PREVIOUS_KEY_VERSION ||
      env.WEBHOOK_SECRET_PREVIOUS_KEY_VERSION === env.WEBHOOK_SECRET_KEY_VERSION)
  ) {
    throw new Error(
      "WEBHOOK_SECRET_PREVIOUS_KEY_VERSION must identify a different previous key",
    );
  }
  if (!env.REDIS_URL && env.ALLOW_IN_MEMORY_RATE_LIMIT !== "1") {
    throw new Error(
      "REDIS_URL is required in production for shared rate limiting; set ALLOW_IN_MEMORY_RATE_LIMIT=1 only for a deliberate single-replica deployment",
    );
  }
}

/** Parses and validates the environment once, at bootstrap. */
export function loadConfig(source: NodeJS.ProcessEnv = process.env): AppConfig {
  const { env, contracts, adminAddresses } = parseServerEnv(source);
  if (env.SOROBAN_SOURCE_SECRET && !StrKey.isValidEd25519SecretSeed(env.SOROBAN_SOURCE_SECRET)) {
    throw new Error("SOROBAN_SOURCE_SECRET is not a valid Stellar secret seed");
  }
  assertProductionConfig(env);
  const network = networkConfig(env.STELLAR_NETWORK);
  const rpcUrls = resolveRpcUrls(env, network);
  const primaryRpcUrl = rpcUrls[0] ?? network.rpcUrl;
  const horizonUrl = env.STELLAR_HORIZON_URL ?? network.horizonUrl;
  if (env.NODE_ENV === "production") {
    for (const url of rpcUrls) assertPublicHttps("STELLAR_RPC_URL", url);
    assertPublicHttps("STELLAR_HORIZON_URL", horizonUrl);
  }
  const sameSite: CookieSameSite =
    env.REFRESH_COOKIE_SAMESITE ?? (env.NODE_ENV === "production" ? "none" : "lax");
  return {
    env: {
      ...env,
      STELLAR_RPC_URL: primaryRpcUrl,
      STELLAR_RPC_URLS: rpcUrls.join(","),
      STELLAR_HORIZON_URL: horizonUrl,
    },
    contracts,
    adminAddresses,
    network,
    cookies: {
      secure: env.NODE_ENV === "production" || sameSite === "none",
      sameSite,
      domain: env.COOKIE_DOMAIN,
    },
    sorobanSourceSecret: env.SOROBAN_SOURCE_SECRET,
    rpcUrls: rpcUrls.length > 0 ? rpcUrls : [network.rpcUrl],
    rpc: rpcResilienceFromEnv(env),
  };
}
