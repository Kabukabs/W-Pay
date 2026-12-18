import { describe, expect, it } from "vitest";
import { NETWORKS } from "@wpay/config";
import { buildStellarToml } from "./stellar-toml";
import { GET } from "../src/app/.well-known/stellar.toml/route";

describe("SEP-1 stellar.toml generation (#122)", () => {
  it("emits the canonical NETWORK_PASSPHRASE for testnet, futurenet, and mainnet", () => {
    for (const network of ["testnet", "futurenet", "mainnet"] as const) {
      const toml = buildStellarToml({
        STELLAR_NETWORK: network,
        NEXT_PUBLIC_SITE_URL: "https://pay.wpay.example",
        NODE_ENV: "production",
      });
      expect(toml).toContain(`NETWORK_PASSPHRASE = "${NETWORKS[network].networkPassphrase}"`);
      expect(toml).toContain('ORG_URL = "https://pay.wpay.example"');
      expect(toml).not.toContain("wpay-web.vercel.app");
    }
  });

  it("supports VERCEL_URL fallback and development localhost default", () => {
    const vercelToml = buildStellarToml({
      STELLAR_NETWORK: "mainnet",
      VERCEL_URL: "custom-preview.example.com",
      NODE_ENV: "production",
    });
    expect(vercelToml).toContain('ORG_URL = "https://custom-preview.example.com"');

    const devToml = buildStellarToml({
      STELLAR_NETWORK: "testnet",
      NODE_ENV: "development",
    });
    expect(devToml).toContain('ORG_URL = "http://localhost:3000"');
  });

  it("rejects missing production origin, invalid URLs, and unsupported networks", () => {
    expect(() =>
      buildStellarToml({ STELLAR_NETWORK: "mainnet", NODE_ENV: "production" }),
    ).toThrow(/NEXT_PUBLIC_SITE_URL/);

    expect(() =>
      buildStellarToml({
        STELLAR_NETWORK: "mainnet",
        NEXT_PUBLIC_SITE_URL: "not-a-url",
        NODE_ENV: "production",
      }),
    ).toThrow(/Invalid site origin/);

    expect(() =>
      buildStellarToml({
        STELLAR_NETWORK: "invalidnet",
        NEXT_PUBLIC_SITE_URL: "https://pay.wpay.example",
        NODE_ENV: "production",
      }),
    ).toThrow(/unknown STELLAR_NETWORK/);
  });

  it("serves /.well-known/stellar.toml as text/plain; charset=utf-8", async () => {
    const prevNet = process.env.STELLAR_NETWORK;
    const prevUrl = process.env.NEXT_PUBLIC_SITE_URL;
    process.env.STELLAR_NETWORK = "mainnet";
    process.env.NEXT_PUBLIC_SITE_URL = "https://pay.wpay.example";
    try {
      const response = GET();
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      const body = await response.text();
      expect(body).toContain(`NETWORK_PASSPHRASE = "${NETWORKS.mainnet.networkPassphrase}"`);
      expect(body).toContain('ORG_URL = "https://pay.wpay.example"');
    } finally {
      if (prevNet === undefined) delete process.env.STELLAR_NETWORK;
      else process.env.STELLAR_NETWORK = prevNet;
      if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
      else process.env.NEXT_PUBLIC_SITE_URL = prevUrl;
    }
  });
});
