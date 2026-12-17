import { expect, test, type Page } from "@playwright/test";

const API = "http://localhost:4100";
const INVOICE_NUMBER = "INV-202612-A1B2C3D4E5F60718";
const TX_HASH = "a".repeat(64);
const CHUNK_URL = /\/_next\/static\/chunks\/.*\.js(\?.*)?$/;

const openInvoice = {
  id: "inv_playwright",
  number: INVOICE_NUMBER,
  merchantId: "mer_playwright",
  merchantName: "Playwright Merchant",
  merchantWebsite: null,
  merchantDescription: null,
  feeBps: 250,
  fee: "250000",
  net: "9750000",
  token: "native",
  amount: "10000000",
  memo: "playwright",
  status: "OPEN",
  dueAt: new Date(Date.now() + 86_400_000).toISOString(),
  paidAt: null,
  paymentId: null,
  contractInvoiceId: null,
  contractPaymentId: null,
  txHash: null,
  customerEmail: null,
  createdAt: new Date().toISOString(),
};

async function mockApi(page: Page): Promise<void> {
  await page.route(`${API}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (status: number, body: unknown) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (path === "/v1/auth/refresh") return json(401, { code: "UNAUTHENTICATED" });
    if (path === `/v1/invoices/public/${INVOICE_NUMBER}`) return json(200, openInvoice);
    if (path === `/v1/invoices/public/${INVOICE_NUMBER}/intent`) {
      return json(201, {
        xdr: "AAAAAgAAAAA8LDSl/jWu0rc/zJ5YARuWkZbUbq0X449WXJtNri270gAAAGQAAAAAAAAAAgAAAAEAAAAAAAAAAAAAAABrDUmAAAAAAAAAAAEAAAAAAAAACwAAAAAAAAACAAAAAAAAAAA=",
        networkPassphrase: "Test SDF Network ; September 2015",
        contractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
        method: "create_payment",
        description: "Pay merchant through PaymentRouter",
      });
    }
    if (path === "/v1/transactions/submit") {
      return json(201, { hash: TX_HASH, status: "SUCCESS", ledger: 123 });
    }
    if (path === `/v1/invoices/public/${INVOICE_NUMBER}/confirm`) {
      return json(201, {
        ...openInvoice,
        status: "PAID",
        paidAt: new Date().toISOString(),
        txHash: TX_HASH,
      });
    }
    return json(404, { code: "NOT_FOUND" });
  });
}

async function findInvoice(page: Page): Promise<void> {
  await page.getByLabel("Invoice number").fill(INVOICE_NUMBER);
  await page.getByRole("button", { name: "Find invoice" }).click();
}

async function chunkUrls(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .map((entry) => entry.name)
      .filter((url) => url.includes("/_next/static/chunks/")),
  );
}

test("loads the QR chunk on demand and keeps QR code out of the initial paint", async ({
  page,
}) => {
  await mockApi(page);
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Find invoice" })).toBeVisible();
  await expect(page.locator(".checkout-qr")).toHaveCount(0);
  const initialChunks = await chunkUrls(page);

  const requested: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let held = 0;
  await page.route(CHUNK_URL, async (route) => {
    requested.push(route.request().url());
    held += 1;
    await gate;
    await route.continue();
  });

  try {
    await findInvoice(page);
    await expect(page.getByText("Loading QR code…")).toBeVisible();
    await expect.poll(() => held).toBeGreaterThan(0);
  } finally {
    release();
  }
  await expect(page.getByText(`Scan to open invoice ${INVOICE_NUMBER} on a phone.`)).toBeVisible();
  await expect(page.locator(".checkout-qr svg")).toBeVisible();
  expect(requested.some((url) => !initialChunks.includes(url))).toBe(true);
});

test("shows the QR fallback without breaking checkout when the chunk fails", async ({ page }) => {
  await mockApi(page);
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Find invoice" })).toBeVisible();
  await page.route(CHUNK_URL, (route) => route.abort());

  await findInvoice(page);
  await expect(
    page.getByText(
      "QR code unavailable. Copy the invoice number or open this page on your phone instead.",
    ),
  ).toBeVisible();
  await expect(page.getByText("Playwright Merchant")).toBeVisible();
  await expect(page.getByRole("button", { name: "Pay invoice" })).toBeVisible();
});

test("loads wallet code only when the payer connects a wallet", async ({ page }) => {
  await mockApi(page);
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Find invoice" })).toBeVisible();

  await findInvoice(page);
  await expect(page.getByText(`Scan to open invoice ${INVOICE_NUMBER} on a phone.`)).toBeVisible();
  const before = await chunkUrls(page);

  await page.getByRole("button", { name: "Connect wallet" }).click();
  await expect(page.getByText(/No Stellar wallet detected/)).toBeVisible();
  const after = await chunkUrls(page);
  expect(after.filter((url) => !before.includes(url)).length).toBeGreaterThan(0);
});
