/**
 * Environment-independent configuration plus validated server env parsing.
 *
 * Nothing here reads `process.env` at import time: the same module is bundled
 * into the browser apps, where `process` may not exist.
 */
import { z } from "zod";

export type StellarNetwork = "futurenet" | "testnet" | "mainnet";

export interface NetworkConfig {
  name: StellarNetwork;
  networkPassphrase: string;
  rpcUrl: string;
  horizonUrl: string;
  explorerUrl: string;
  friendbotUrl: string | null;
}

export const NETWORKS: Record<StellarNetwork, NetworkConfig> = {
  futurenet: {
    name: "futurenet",
    networkPassphrase: "Test SDF Future Network ; October 2022",
    rpcUrl: "https://rpc-futurenet.stellar.org",
    horizonUrl: "https://horizon-futurenet.stellar.org",
    explorerUrl: "https://stellar.expert/explorer/futurenet",
    friendbotUrl: "https://friendbot-futurenet.stellar.org",
  },
  testnet: {
    name: "testnet",
    networkPassphrase: "Test SDF Network ; September 2015",
    rpcUrl: "https://soroban-testnet.stellar.org",
    horizonUrl: "https://horizon-testnet.stellar.org",
    explorerUrl: "https://stellar.expert/explorer/testnet",
    friendbotUrl: "https://friendbot.stellar.org",
  },
  mainnet: {
    name: "mainnet",
    networkPassphrase: "Public Global Stellar Network ; September 2015",
    rpcUrl: "https://soroban-rpc.stellar.org",
    horizonUrl: "https://horizon.stellar.org",
    explorerUrl: "https://stellar.expert/explorer/public",
    friendbotUrl: null,
  },
};

export function networkConfig(name: string | undefined): NetworkConfig {
  const key = (name ?? "testnet") as StellarNetwork;
  const config = NETWORKS[key];
  if (!config) {
    throw new Error(`unknown STELLAR_NETWORK "${name}" (expected futurenet, testnet or mainnet)`);
  }
  return config;
}

/** Names of every contract, matching the crate names without the prefix. */
export const CONTRACT_NAMES = [
  "paymentRouter",
  "invoiceManager",
  "escrowManager",
  "refundManager",
  "subscriptionManager",
  "settlementManager",
  "merchantRegistry",
  "treasuryVault",
  "feeManager",
  "configurationManager",
  "emergencyPause",
  "roleManager",
  "upgradeManager",
  "priceOracle",
  "governance",
  "impactNft",
] as const;

export type ContractName = (typeof CONTRACT_NAMES)[number];
export type ContractIds = Partial<Record<ContractName, string>>;

/** Env var name for a contract, e.g. paymentRouter -> CONTRACT_PAYMENT_ROUTER_ID. */
export function contractEnvVar(name: ContractName): string {
  const snake = name.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase();
  return `CONTRACT_${snake}_ID`;
}

export function contractsFromEnv(env: NodeJS.ProcessEnv | Record<string, string | undefined>): ContractIds {
  const ids: ContractIds = {};
  for (const name of CONTRACT_NAMES) {
    const envVar = contractEnvVar(name);
    const value = env[envVar];
    if (value !== undefined && value !== "") {
      if (!contractAddress.safeParse(value).success) {
        throw new Error(
          `${envVar} must be a valid Soroban contract ID (56-character C... StrKey)`,
        );
      }
      ids[name] = value;
    }
  }
  return ids;
}

export function requireContract(ids: ContractIds, name: ContractName): string {
  const id = ids[name];
  if (!id) {
    throw new Error(
      `contract ${name} is not configured; set ${contractEnvVar(name)} after deploying it`,
    );
  }
  return id;
}

const accountAddress = z
  .string()
  .regex(/^G[A-Z2-7]{55}$/, "must be a 56-character Stellar account StrKey (G...)");
const contractAddress = z
  .string()
  .regex(/^C[A-Z2-7]{55}$/, "must be a 56-character Soroban contract StrKey (C...)");
const secretSeed = z
  .string()
  .regex(/^S[A-Z2-7]{55}$/, "must be a 56-character Stellar secret seed (S...)");

const PLACEHOLDER_HOSTS = ["example.com", "example", "configuration-required.invalid"];

/** Validates that a URL uses HTTPS and points to a non-placeholder public host. */
export function assertPublicHttps(name: string, value: string): void {
  const url = new URL(value);
  if (url.protocol !== "https:") {
    throw new Error(`${name} must use https in production`);
  }
  const host = url.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "[::1]" ||
    host === "0.0.0.0" ||
    PLACEHOLDER_HOSTS.some((placeholder) => host === placeholder || host.endsWith(`.${placeholder}`))
  ) {
    throw new Error(`${name} must be a real public hostname in production`);
  }
}

/** Parses a comma-separated (or JSON array) list of RPC endpoint URLs. */
export function parseRpcUrlList(value: string | undefined): string[] {
  if (!value) return [];
  const trimmed = value.trim();
  if (!trimmed) return [];
  let entries: unknown[];
  if (trimmed.startsWith("[")) {
    try {
      entries = JSON.parse(trimmed) as unknown[];
    } catch {
      return [trimmed];
    }
    if (!Array.isArray(entries)) return [trimmed];
  } else {
    entries = trimmed.split(/[\s,]+/);
  }
  return entries
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function isRpcUrlList(value: string | undefined): boolean {
  const entries = parseRpcUrlList(value);
  if (!value?.trim()) return true;
  if (entries.length === 0) return false;
  return entries.every((entry) => {
    try {
      const url = new URL(entry);
      return url.protocol === "http:" || url.protocol === "https:";
    } catch {
      return false;
    }
  });
}

export interface RpcResilienceSettings {
  timeoutMs: number;
  maxAttempts: number;
  backoffBaseMs: number;
  backoffMaxMs: number;
  circuitFailureThreshold: number;
  circuitCooldownMs: number;
}

export const DEFAULT_RPC_RESILIENCE: RpcResilienceSettings = {
  timeoutMs: 5_000,
  maxAttempts: 3,
  backoffBaseMs: 200,
  backoffMaxMs: 2_000,
  circuitFailureThreshold: 3,
  circuitCooldownMs: 30_000,
};

export type RpcEnv = Partial<
  Pick<
    ServerEnv,
    | "STELLAR_RPC_URL"
    | "STELLAR_RPC_URLS"
    | "STELLAR_RPC_FALLBACK_URLS"
    | "STELLAR_RPC_TIMEOUT_MS"
    | "STELLAR_RPC_MAX_ATTEMPTS"
    | "STELLAR_RPC_BACKOFF_MS"
    | "STELLAR_RPC_MAX_BACKOFF_MS"
    | "STELLAR_RPC_CIRCUIT_FAILURE_THRESHOLD"
    | "STELLAR_RPC_CIRCUIT_COOLDOWN_MS"
  >
>;

/**
 * Resolves the ordered RPC endpoint failover list.
 *
 * `STELLAR_RPC_URLS` takes precedence over `STELLAR_RPC_URL`; when neither is
 * set the network default is used. `STELLAR_RPC_FALLBACK_URLS` is always
 * appended. Duplicate URLs are removed while preserving order.
 */
export function resolveRpcUrls(
  env: RpcEnv,
  network?: Pick<NetworkConfig, "rpcUrl"> | string,
): string[] {
  const explicit = parseRpcUrlList(env.STELLAR_RPC_URLS);
  const primary =
    explicit.length > 0
      ? explicit
      : env.STELLAR_RPC_URL?.trim()
        ? [env.STELLAR_RPC_URL.trim()]
        : [];
  const networkUrl = typeof network === "string" ? network : network?.rpcUrl;
  const ordered =
    primary.length > 0 ? primary : networkUrl ? [networkUrl] : [];
  const fallbacks = parseRpcUrlList(env.STELLAR_RPC_FALLBACK_URLS);
  return [...new Set([...ordered, ...fallbacks])];
}

/** Maps validated environment settings onto SDK client options. */
export function rpcResilienceFromEnv(env: RpcEnv): RpcResilienceSettings {
  return {
    timeoutMs: env.STELLAR_RPC_TIMEOUT_MS ?? DEFAULT_RPC_RESILIENCE.timeoutMs,
    maxAttempts: env.STELLAR_RPC_MAX_ATTEMPTS ?? DEFAULT_RPC_RESILIENCE.maxAttempts,
    backoffBaseMs: env.STELLAR_RPC_BACKOFF_MS ?? DEFAULT_RPC_RESILIENCE.backoffBaseMs,
    backoffMaxMs: env.STELLAR_RPC_MAX_BACKOFF_MS ?? DEFAULT_RPC_RESILIENCE.backoffMaxMs,
    circuitFailureThreshold:
      env.STELLAR_RPC_CIRCUIT_FAILURE_THRESHOLD ??
      DEFAULT_RPC_RESILIENCE.circuitFailureThreshold,
    circuitCooldownMs:
      env.STELLAR_RPC_CIRCUIT_COOLDOWN_MS ?? DEFAULT_RPC_RESILIENCE.circuitCooldownMs,
  };
}

export const ServerEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32),
  JWT_EXPIRES_IN: z.string().regex(/^\d+[smhd]?$/, "use a duration such as 900, 15m, 1h or 7d").default("1h"),
  JWT_REFRESH_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  AUTH_EMAIL_API_KEY: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.string().min(1).optional(),
  ),
  AUTH_EMAIL_FROM: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.string().email().optional(),
  ),
  EMAIL_VERIFICATION_REQUIRED: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  PASSWORD_RESET_TOKEN_TTL_MINUTES: z.coerce.number().int().min(5).max(120).default(30),
  EMAIL_VERIFICATION_TOKEN_TTL_HOURS: z.coerce.number().int().min(1).max(168).default(24),
  STELLAR_NETWORK: z.enum(["futurenet", "testnet", "mainnet"]).default("testnet"),
  STELLAR_RPC_URL: z.string().url().optional(),
  /** Comma-separated ordered failover list; takes precedence over STELLAR_RPC_URL. */
  STELLAR_RPC_URLS: z
    .string()
    .optional()
    .refine(isRpcUrlList, { message: "must be a comma-separated list of http(s) URLs" }),
  /** Comma-separated endpoints appended after the primary endpoint(s). */
  STELLAR_RPC_FALLBACK_URLS: z
    .string()
    .optional()
    .refine(isRpcUrlList, { message: "must be a comma-separated list of http(s) URLs" }),
  STELLAR_RPC_TIMEOUT_MS: z.coerce.number().int().min(1).max(120_000).default(5_000),
  STELLAR_RPC_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(3),
  STELLAR_RPC_BACKOFF_MS: z.coerce.number().int().min(0).max(30_000).default(200),
  STELLAR_RPC_MAX_BACKOFF_MS: z.coerce.number().int().min(0).max(120_000).default(2_000),
  STELLAR_RPC_CIRCUIT_FAILURE_THRESHOLD: z.coerce.number().int().min(1).max(100).default(3),
  STELLAR_RPC_CIRCUIT_COOLDOWN_MS: z.coerce.number().int().min(100).max(600_000).default(30_000),
  STELLAR_HORIZON_URL: z.string().url().optional(),
  SOROBAN_SOURCE_SECRET: secretSeed.optional(),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  API_PUBLIC_URL: z.string().url().default("http://localhost:4000"),
  WEB_PUBLIC_URL: z.string().url().default("http://localhost:3000"),
  /** Additional browser origins allowed by CORS, comma-separated. */
  CORS_ORIGINS: z.string().optional(),
  /** Failed sign-ins per account before a temporary lock. */
  LOGIN_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(1_000).default(5),
  /** Per-account lock window in minutes. */
  LOGIN_LOCKOUT_MINUTES: z.coerce.number().int().min(1).max(10_080).default(15),
  WEBHOOK_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(6),
  WEBHOOK_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(5_000),
  WEBHOOK_SECRET_ENCRYPTION_KEY: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.string().regex(/^[0-9a-fA-F]{64}$/).optional(),
  ),
  WEBHOOK_SECRET_KEY_VERSION: z.string().regex(/^[a-zA-Z0-9_-]{1,32}$/).default("v1"),
  WEBHOOK_SECRET_PREVIOUS_ENCRYPTION_KEY: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.string().regex(/^[0-9a-fA-F]{64}$/).optional(),
  ),
  WEBHOOK_SECRET_PREVIOUS_KEY_VERSION: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.string().regex(/^[a-zA-Z0-9_-]{1,32}$/).optional(),
  ),
  WEBHOOK_SECRET_ROTATION_GRACE_HOURS: z.coerce.number().int().min(1).max(168).default(24),
  RETENTION_DRY_RUN: z.enum(["0", "1"]).default("0"),
  RETENTION_BATCH_SIZE: z.coerce.number().int().min(1).max(1_000).default(250),
  RETENTION_MAX_BATCHES_PER_RUN: z.coerce.number().int().min(1).max(20).default(4),
  WALLET_NONCE_RETENTION_DAYS: z.coerce.number().int().min(1).max(3_650).default(1),
  ACCOUNT_TOKEN_RETENTION_DAYS: z.coerce.number().int().min(1).max(3_650).default(30),
  IDEMPOTENCY_KEY_RETENTION_DAYS: z.coerce.number().int().min(1).max(3_650).default(1),
  REFRESH_TOKEN_RETENTION_DAYS: z.coerce.number().int().min(1).max(3_650).default(30),
  WEBHOOK_DELIVERY_RETENTION_DAYS: z.coerce.number().int().min(1).max(3_650).default(90),
  WEBHOOK_FAILED_DELIVERY_RETENTION_DAYS: z.coerce.number().int().min(1).max(3_650).default(365),
  NOTIFICATION_READ_RETENTION_DAYS: z.coerce.number().int().min(1).max(3_650).default(180),
  INDEXER_FAILURE_RETENTION_DAYS: z.coerce.number().int().min(1).max(3_650).default(90),
  INDEXED_EVENT_ARCHIVE_AFTER_DAYS: z.coerce.number().int().min(1).max(3_650).default(365),
  /** First ledger scanned when no checkpoint exists. */
  INDEXER_START_LEDGER: z.coerce.number().int().min(0).max(2_147_483_647).default(1),
  /** Events requested per contract per indexer pass. */
  INDEXER_BATCH_SIZE: z.coerce.number().int().min(1).max(1_000).default(100),
  /**
   * Automatic settlement mode. `off` never batches, `prepare` creates durable
   * batches and intents for an operator, `execute` also signs and submits with
   * the dedicated SOROBAN_SOURCE_SECRET operator key.
   */
  SETTLEMENT_AUTOMATION: z.enum(["off", "prepare", "execute"]).default("off"),
  /** Only payments settled longer ago than this are batched. */
  SETTLEMENT_HOLD_HOURS: z.coerce.number().int().min(0).max(720).default(24),
  /** Maximum payees per automatic window (contract/API cap is 20). */
  SETTLEMENT_MAX_ENTRIES: z.coerce.number().int().min(1).max(20).default(20),
  /** On-chain transactions attempted per automatic execution pass. */
  SETTLEMENT_MAX_STEPS: z.coerce.number().int().min(1).max(20).default(5),
  /** Base delay between automatic execution retries; doubles per attempt. */
  SETTLEMENT_RETRY_MINUTES: z.coerce.number().int().min(1).max(1_440).default(30),
  /** Alert when a batch is still not executed after this many minutes. */
  SETTLEMENT_DELAY_ALERT_MINUTES: z.coerce.number().int().min(1).max(10_080).default(120),
  /** Operator address used to prepare intents when no signer secret is set. */
  SETTLEMENT_OPERATOR_ADDRESS: accountAddress.optional(),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(120),
  /** Fixed rate-limit window in milliseconds. */
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1_000).max(3_600_000).default(60_000),
  /** Enables the shared rate-limit counters; unset means in-process counters. */
  REDIS_URL: z.string().url().optional(),
  /** Explicit opt-in required to run production with per-process limits. */
  ALLOW_IN_MEMORY_RATE_LIMIT: z.enum(["0", "1"]).default("0"),
  /**
   * Express `trust proxy` hop count. Explicit values (including 0) are honored;
   * when unset it defaults to 1 in production behind Caddy/ingress and 0 otherwise.
   */
  TRUST_PROXY: z.coerce.number().int().min(0).max(10).optional(),
  /** SameSite mode for the refresh/CSRF cookies; defaults to `none` in production. */
  REFRESH_COOKIE_SAMESITE: z.enum(["lax", "strict", "none"]).optional(),
  /** Optional parent domain for cookies in a first-party deployment. */
  COOKIE_DOMAIN: z.string().min(1).optional(),
  ADMIN_ADDRESSES: z.string().default(""),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
});

export type ServerEnv = z.infer<typeof ServerEnvSchema>;

/**
 * Resolves the effective Express `trust proxy` hop count. An explicit value,
 * including 0, always wins; only an unset variable falls back to the
 * environment default (1 in production, 0 elsewhere).
 */
export function resolveTrustProxy(env: Pick<ServerEnv, "NODE_ENV" | "TRUST_PROXY">): number {
  if (env.TRUST_PROXY !== undefined) return env.TRUST_PROXY;
  return env.NODE_ENV === "production" ? 1 : 0;
}

export function parseServerEnv(env: NodeJS.ProcessEnv): {
  env: ServerEnv;
  contracts: ContractIds;
  adminAddresses: string[];
} {
  const parsed = ServerEnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    throw new Error(`invalid environment: ${issues}`);
  }
  if (parsed.data.NODE_ENV === "production") {
    if (!env.STELLAR_NETWORK?.trim()) {
      throw new Error(
        "STELLAR_NETWORK is required in production (expected futurenet, testnet or mainnet)",
      );
    }
    if (parsed.data.STELLAR_RPC_URL) {
      assertPublicHttps("STELLAR_RPC_URL", parsed.data.STELLAR_RPC_URL);
    }
    for (const url of parseRpcUrlList(parsed.data.STELLAR_RPC_URLS)) {
      assertPublicHttps("STELLAR_RPC_URLS", url);
    }
    for (const url of parseRpcUrlList(parsed.data.STELLAR_RPC_FALLBACK_URLS)) {
      assertPublicHttps("STELLAR_RPC_FALLBACK_URLS", url);
    }
    if (parsed.data.STELLAR_HORIZON_URL) {
      assertPublicHttps("STELLAR_HORIZON_URL", parsed.data.STELLAR_HORIZON_URL);
    }
  }
  const adminAddresses = parsed.data.ADMIN_ADDRESSES.split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  for (const candidate of adminAddresses) {
    if (!accountAddress.safeParse(candidate).success) {
      throw new Error(
        `ADMIN_ADDRESSES contains an invalid Stellar account address (expected 56-character G... StrKey): ${candidate}`,
      );
    }
  }
  if (parsed.data.SETTLEMENT_AUTOMATION !== "off") {
    if (!parsed.data.SOROBAN_SOURCE_SECRET && !parsed.data.SETTLEMENT_OPERATOR_ADDRESS) {
      throw new Error(
        "SETTLEMENT_AUTOMATION requires SOROBAN_SOURCE_SECRET or SETTLEMENT_OPERATOR_ADDRESS so intents have an operator",
      );
    }
    if (parsed.data.SETTLEMENT_AUTOMATION === "execute" && !parsed.data.SOROBAN_SOURCE_SECRET) {
      throw new Error(
        "SETTLEMENT_AUTOMATION=execute requires a dedicated SOROBAN_SOURCE_SECRET operator signer",
      );
    }
  }
  return { env: parsed.data, contracts: contractsFromEnv(env), adminAddresses };
}

/** Fee in stroops for `amount` at `bps`, rounded down (matches FeeManager). */
export function feeFor(amount: bigint, bps: number): bigint {
  if (bps < 0 || bps > 1000) throw new Error("fee bps must be between 0 and 1000");
  if (amount < 0n) throw new Error("amount must not be negative");
  return (amount * BigInt(bps)) / 10_000n;
}

export function splitAmount(amount: bigint, bps: number): { fee: bigint; net: bigint } {
  const fee = feeFor(amount, bps);
  return { fee, net: amount - fee };
}

/** Converts a human decimal string ("12.5") into stroops for 7-decimal assets. */
export function toStroops(value: string, decimals = 7): bigint {
  if (!/^\d+(\.\d+)?$/.test(value)) throw new Error(`invalid decimal amount: ${value}`);
  const [whole, fraction = ""] = value.split(".");
  if (fraction.length > decimals) {
    throw new Error(`too many decimal places for ${decimals}-decimal asset`);
  }
  const padded = fraction.padEnd(decimals, "0");
  return BigInt(whole + padded);
}

export function fromStroops(value: bigint, decimals = 7): string {
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(decimals + 1, "0");
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

/**
 * Stellar asset registry.
 *
 * Assets are addressed on chain by their Stellar Asset Contract (SAC) id, not
 * by ticker. The registry is curated: an asset is only `verified` when both its
 * issuer account and its SAC id on the given network are the canonical values.
 * Anything else is reported as unverified so a checkout can never present an
 * impostor token as USDC.
 */
export type AssetType = "native" | "credit_alphanum4" | "credit_alphanum12";
export type AssetRiskLevel = "low" | "medium" | "high";

export interface StellarAssetDefinition {
  code: string;
  /** Issuer account (G...); null for native XLM. */
  issuer: string | null;
  network: StellarNetwork;
  type: AssetType;
  /** Deployed Stellar Asset Contract id (C...); null for an undeployed asset. */
  contractId: string | null;
  decimals: number;
  /** Curated issuer + SAC match. Unverified assets are never presented as trusted. */
  verified: boolean;
  riskLevel: AssetRiskLevel;
  /** A trustline is required on a classic Stellar account before receiving it. */
  trustlineRequired: boolean;
  label: string;
}

const USDC_MAINNET_ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const USDC_TESTNET_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

/**
 * Curated, network-scoped assets. XLM has no issuer and no trustline. USDC is
 * Circle's native Stellar issuance; the SAC ids come from Circle's published
 * contract list (mainnet `CCW67…MI75`, testnet `CBIEL…DAMA`).
 */
export const STELLAR_ASSETS: readonly StellarAssetDefinition[] = [
  {
    code: "XLM",
    issuer: null,
    network: "mainnet",
    type: "native",
    contractId: "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA",
    decimals: 7,
    verified: true,
    riskLevel: "low",
    trustlineRequired: false,
    label: "Stellar Lumens (XLM)",
  },
  {
    code: "XLM",
    issuer: null,
    network: "testnet",
    type: "native",
    contractId: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
    decimals: 7,
    verified: true,
    riskLevel: "low",
    trustlineRequired: false,
    label: "Stellar Lumens (XLM) — Testnet",
  },
  {
    code: "XLM",
    issuer: null,
    network: "futurenet",
    type: "native",
    contractId: "CB64D3G7SM2RTH6JSGG34DDTFTQ5CFDKVDZJZSODMCX4NJ2HV2KN7OHT",
    decimals: 7,
    verified: true,
    riskLevel: "low",
    trustlineRequired: false,
    label: "Stellar Lumens (XLM) — Futurenet",
  },
  {
    code: "USDC",
    issuer: USDC_MAINNET_ISSUER,
    network: "mainnet",
    type: "credit_alphanum4",
    contractId: "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
    decimals: 7,
    verified: true,
    riskLevel: "low",
    trustlineRequired: true,
    label: "USD Coin (USDC) — Circle",
  },
  {
    code: "USDC",
    issuer: USDC_TESTNET_ISSUER,
    network: "testnet",
    type: "credit_alphanum4",
    contractId: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
    decimals: 7,
    verified: true,
    riskLevel: "low",
    trustlineRequired: true,
    label: "USD Coin (USDC) — Circle Testnet",
  },
];

/** Asset descriptor returned by the API; `code` is null when unrecognised. */
export interface StellarAssetInfo {
  network: StellarNetwork;
  /** Value as stored on payment/invoice records (`native` or a SAC/account id). */
  token: string;
  code: string | null;
  issuer: string | null;
  contractId: string | null;
  type: AssetType | null;
  decimals: number;
  verified: boolean;
  riskLevel: AssetRiskLevel;
  trustlineRequired: boolean;
  label: string;
}

export function listAssets(network: StellarNetwork): StellarAssetDefinition[] {
  return STELLAR_ASSETS.filter((asset) => asset.network === network);
}

/** Looks up a verified asset by asset code and issuer on a network. */
export function assetByCode(
  network: StellarNetwork,
  code: string,
  issuer: string | null,
): StellarAssetDefinition | null {
  return (
    STELLAR_ASSETS.find(
      (asset) =>
        asset.network === network &&
        asset.code.toUpperCase() === code.toUpperCase() &&
        asset.issuer === issuer,
    ) ?? null
  );
}

/**
 * Resolves a payment token (`native` or a SAC/account address) into registry
 * metadata. Unknown tokens are returned as unverified rather than guessed: the
 * caller must not display a familiar ticker for an unregistered contract.
 */
export function describeAsset(network: StellarNetwork, token: string): StellarAssetInfo {
  const trimmed = token.trim();
  if (trimmed.toLowerCase() === "native") {
    const xlm = assetByCode(network, "XLM", null);
    const xlmSac = STELLAR_ASSETS.find(
      (asset) => asset.network === network && asset.type === "native",
    )?.contractId;
    return {
      network,
      token: "native",
      code: "XLM",
      issuer: null,
      contractId: xlmSac ?? null,
      type: "native",
      decimals: xlm?.decimals ?? 7,
      verified: true,
      riskLevel: xlm?.riskLevel ?? "low",
      trustlineRequired: false,
      label: xlm?.label ?? "Stellar Lumens (XLM)",
    };
  }
  const match = STELLAR_ASSETS.find(
    (asset) =>
      asset.network === network &&
      (asset.contractId === trimmed || asset.issuer === trimmed),
  );
  if (match) {
    return { ...match, token: trimmed };
  }
  return {
    network,
    token: trimmed,
    code: null,
    issuer: null,
    contractId: trimmed.startsWith("C") ? trimmed : null,
    type: null,
    decimals: 7,
    verified: false,
    riskLevel: "high",
    trustlineRequired: true,
    label: "Unverified asset",
  };
}

/** Idempotency / cursor helpers shared by the API and SDK. */
export const DEFAULT_PAGE_SIZE = 20;

export function clampPageSize(limit: number | undefined): number {
  if (!limit || Number.isNaN(limit)) return DEFAULT_PAGE_SIZE;
  return Math.min(Math.max(Math.trunc(limit), 1), 100);
}
