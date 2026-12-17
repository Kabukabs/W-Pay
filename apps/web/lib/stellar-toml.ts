import { networkConfig } from "@wpay/config";

export interface StellarTomlEnv {
  STELLAR_NETWORK?: string;
  NEXT_PUBLIC_STELLAR_NETWORK?: string;
  NEXT_PUBLIC_SITE_URL?: string;
  SITE_URL?: string;
  VERCEL_URL?: string;
  NODE_ENV?: string;
}

function resolveOrigin(env: StellarTomlEnv): string {
  const raw =
    env.NEXT_PUBLIC_SITE_URL?.trim() ||
    env.SITE_URL?.trim() ||
    (env.VERCEL_URL?.trim() ? `https://${env.VERCEL_URL.trim()}` : "");

  if (!raw) {
    if (env.NODE_ENV === "production") {
      throw new Error(
        "NEXT_PUBLIC_SITE_URL (or SITE_URL) must be configured in production to generate /.well-known/stellar.toml",
      );
    }
    return "http://localhost:3000";
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid site origin URL for stellar.toml: "${raw}"`);
  }

  const isLocal = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && (!isLocal ? env.NODE_ENV !== "production" : true))) {
    throw new Error(
      `Site origin URL for stellar.toml must use https:// (or http://localhost in development): "${raw}"`,
    );
  }

  return parsed.origin;
}

export function buildStellarToml(env: StellarTomlEnv = process.env): string {
  const networkName = env.STELLAR_NETWORK?.trim() || env.NEXT_PUBLIC_STELLAR_NETWORK?.trim() || "testnet";
  const network = networkConfig(networkName);
  const origin = resolveOrigin(env);

  return [
    "# SEP-1 stellar.toml for W-Pay.",
    "#",
    "# W-Pay is a self-hosted, non-custodial payment gateway, not a Stellar anchor.",
    "# It does not offer deposit/withdraw services, quote endpoints or fiat on/off",
    "# ramps, so no SEP-24/31/38 fields are advertised here. This file is unsigned:",
    "# SIGNING_KEY is intentionally absent, and no field below is a compliance claim.",
    `NETWORK_PASSPHRASE = "${network.networkPassphrase}"`,
    "",
    'ORG_NAME = "W-Pay"',
    `ORG_URL = "${origin}"`,
    'ORG_DESCRIPTION = "Non-custodial Stellar payment gateway and Soroban payment protocol. Customers and merchants sign with their own wallets; W-Pay never holds customer keys."',
    'DOCUMENTATION = "https://github.com/Win-Pay/W-Pay"',
    "",
  ].join("\n");
}
