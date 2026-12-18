import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AssetRecord, PublicInvoiceRecord } from "@wpay/types";
import { AssetDisclosure, InvoiceCard } from "./invoice-card";

const TOKEN = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";

function makeInvoice(asset: AssetRecord, overrides: Partial<PublicInvoiceRecord> = {}): PublicInvoiceRecord {
  return {
    id: "inv_1",
    number: "INV-202612-ABC123",
    merchantId: "merch_1",
    token: asset.token,
    amount: asset.decimals === 6 ? "1250000" : "12500000",
    memo: "INV-202612-ABC123",
    reference: "Order 42",
    status: "OPEN",
    dueAt: "2026-12-31T12:00:00.000Z",
    paidAt: null,
    paymentId: null,
    contractInvoiceId: null,
    contractPaymentId: null,
    txHash: null,
    customerEmail: null,
    createdAt: "2026-12-01T12:00:00.000Z",
    merchantName: "Blue Bottle Coffee",
    merchantWebsite: "https://bluebottle.example",
    merchantDescription: "Roastery and cafe",
    feeBps: 250,
    fee: asset.decimals === 6 ? "31250" : "312500",
    net: asset.decimals === 6 ? "1218750" : "12187500",
    asset,
    paymentLinkId: null,
    ...overrides,
  };
}

const verifiedUsdc: AssetRecord = {
  network: "testnet",
  token: TOKEN,
  code: "USDC",
  issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
  contractId: TOKEN,
  type: "credit_alphanum4",
  decimals: 6,
  verified: true,
  riskLevel: "low",
  trustlineRequired: true,
  label: "USDC",
};

const unknownAsset: AssetRecord = {
  network: "testnet",
  token: TOKEN,
  code: null,
  issuer: null,
  contractId: null,
  type: null,
  decimals: 7,
  verified: false,
  riskLevel: "high",
  trustlineRequired: false,
  label: "Unverified asset",
};

describe("mobile invoice disclosure", () => {
  it("renders merchant details, asset identity, decimals and fee breakdown", () => {
    const html = renderToStaticMarkup(
      <InvoiceCard invoice={makeInvoice(verifiedUsdc)} copied={false} onCopyLink={() => undefined} />,
    );
    expect(html).toContain("Blue Bottle Coffee");
    expect(html).toContain("https://bluebottle.example");
    expect(html).toContain("Roastery and cafe");
    expect(html).toContain("INV-202612-ABC123");
    expect(html).toContain("Memo INV-202612-ABC123");
    expect(html).toContain("Ref Order 42");
    expect(html).toContain("USDC");
    expect(html).toContain("Verified");
    expect(html).toContain("Issuer ");
    expect(html).toContain("testnet");
    // USDC has 6 decimals: 1250000 stroops is 1.25, not 0.125.
    expect(html).toContain("1.25");
    expect(html).toContain("Platform fee (2.50%)");
    expect(html).toContain("1.21875");
    expect(html).not.toContain("Unverified asset");
  });

  it("shows unknown tokens as unverified addresses without a familiar ticker", () => {
    const html = renderToStaticMarkup(<AssetDisclosure asset={unknownAsset} />);
    expect(html).toContain("Unverified asset");
    expect(html).toContain("not in the W-Pay asset registry");
    expect(html).toContain(TOKEN.slice(0, 8));
    expect(html).toContain("not verified");
    expect(html).not.toContain("XLM");
    expect(html).not.toContain("USDC");
  });

  it("warns when a curated token is unverified", () => {
    const html = renderToStaticMarkup(
      <AssetDisclosure asset={{ ...verifiedUsdc, verified: false, riskLevel: "medium" }} />,
    );
    expect(html).toContain("USDC");
    expect(html).toContain("Unverified");
    expect(html).toContain("Confirm the code, issuer and network");
  });
});
