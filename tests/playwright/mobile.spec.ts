import { expect, test, type Page } from "@playwright/test";
import {
  expectNoHorizontalOverflow,
  expectNoSeriousA11yViolations,
  expectTouchTarget,
} from "./helpers";

const API = "http://localhost:4100";
const INVOICE_NUMBER = "INV-202612-A1B2C3D4E5F60718";
const CHECKOUT_URL = `http://localhost:3100/?invoice=${INVOICE_NUMBER}`;
const NOW = new Date().toISOString();
const INVOICE = {
  id: "inv_mobile_1",
  number: INVOICE_NUMBER,
  merchantId: "mer_mobile",
  token: "native",
  amount: "123450000",
  memo: "Order-Reference-ABCDEFGHIJKLMNOPQRSTUVWXYZ-0123456789-LONG",
  status: "OPEN",
  dueAt: new Date(Date.now() + 86_400_000).toISOString(),
  paidAt: null,
  paymentId: null,
  contractInvoiceId: null,
  contractPaymentId: null,
  txHash: null,
  customerEmail: null,
  createdAt: NOW,
  asset: {
    network: "testnet",
    token: "native",
    code: "XLM",
    issuer: null,
    contractId: null,
    type: "native",
    decimals: 7,
    verified: true,
    riskLevel: "low",
    trustlineRequired: false,
    label: "Stellar Lumens",
  },
};

async function mockInvoice(page: Page): Promise<void> {
  await page.route(`${API}/v1/invoices/public/${INVOICE_NUMBER}`, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(INVOICE),
    }),
  );
}

async function mockClipboard(page: Page, mode: "resolve" | "reject"): Promise<void> {
  await page.addInitScript(({ clipboardMode }) => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          if (clipboardMode === "reject") throw new Error("clipboard permission denied");
          (window as unknown as { __copiedText?: string }).__copiedText = text;
        },
      },
    });
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: (command: string) => {
        if (command !== "copy") return false;
        const active = document.activeElement as HTMLTextAreaElement | null;
        (window as unknown as { __copiedText?: string }).__copiedText = active?.value ?? "";
        return true;
      },
    });
  }, { clipboardMode: mode });
}

async function expectMobileForm(page: Page): Promise<void> {
  await expectNoHorizontalOverflow(page, "mobile PWA");
  await expectTouchTarget(page.getByLabel("Invoice number"), "Invoice number input");
  await expectTouchTarget(page.getByRole("button", { name: "Look up" }), "Look up button");
}


test("looks up an invoice and copies its payment link at 360px", async ({ page }) => {
  await mockInvoice(page);
  await mockClipboard(page, "resolve");
  await page.goto("/");
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute(
    "content",
    /width=device-width/,
  );
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
    "href",
    /^(?:\.\/|\/)?manifest\.webmanifest$/,
  );
  await expectMobileForm(page);

  await page.getByLabel("Invoice number").fill(INVOICE_NUMBER.toLowerCase());
  await page.getByRole("button", { name: "Look up" }).click();
  await expect(page.getByText(INVOICE_NUMBER)).toBeVisible();
  await expect(page.getByText("OPEN", { exact: true })).toBeVisible();
  await expect(page.getByText("12.345", { exact: true })).toBeVisible();
  await expect(page.getByText(new RegExp(INVOICE.memo))).toBeVisible();
  await expect(page.getByText(/read-only invoice lookup/)).toBeVisible();
  await expectNoHorizontalOverflow(page, "mobile PWA invoice");
  await expectNoSeriousA11yViolations(page, "mobile PWA invoice");

  const copy = page.getByRole("button", { name: "Copy payment link" });
  await expectTouchTarget(copy, "Copy payment link button");
  await copy.click();
  await expect(page.getByRole("button", { name: "Link copied" })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { __copiedText?: string }).__copiedText),
    )
    .toBe(CHECKOUT_URL);
});

test("falls back to execCommand when the async clipboard rejects", async ({ page }) => {
  await mockInvoice(page);
  await mockClipboard(page, "reject");
  await page.goto("/");
  await expectMobileForm(page);
  await page.getByLabel("Invoice number").fill(INVOICE_NUMBER);
  await page.getByRole("button", { name: "Look up" }).click();
  await expect(page.getByText(INVOICE_NUMBER)).toBeVisible();
  await page.getByRole("button", { name: "Copy payment link" }).click();
  await expect(page.getByRole("button", { name: "Link copied" })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { __copiedText?: string }).__copiedText),
    )
    .toBe(CHECKOUT_URL);
  await expectNoHorizontalOverflow(page, "mobile PWA clipboard fallback");
});

test("shows a lookup error and recovers on the next lookup", async ({ page }) => {
  await page.route(`${API}/v1/invoices/public/**`, (route) => {
    const requested = new URL(route.request().url()).pathname.split("/").pop();
    if (requested === INVOICE_NUMBER) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(INVOICE),
      });
    }
    return route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({ statusCode: 404, code: "NOT_FOUND", message: "Invoice was not found" }),
    });
  });
  await page.goto("/");
  await expectMobileForm(page);
  await page.getByLabel("Invoice number").fill("INV-202612-BADBAD");
  await page.getByRole("button", { name: "Look up" }).click();
  await expect(page.getByText(/Invoice was not found/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy payment link" })).toHaveCount(0);
  await expectNoHorizontalOverflow(page, "mobile PWA error");

  await page.getByLabel("Invoice number").fill(INVOICE_NUMBER);
  await page.getByRole("button", { name: "Look up" }).click();
  await expect(page.getByText(INVOICE_NUMBER)).toBeVisible();
  await expect(page.getByText(/Invoice was not found/)).toHaveCount(0);
  await expectNoHorizontalOverflow(page, "mobile PWA recovered invoice");
});

test("serves PWA manifest and icon metadata at 360px", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle("W-Pay Mobile · Invoice lookup");
  expect(page.viewportSize()).toEqual({ width: 360, height: 800 });
  await expectNoHorizontalOverflow(page, "mobile PWA shell");
  await expectMobileForm(page);
  await expectNoSeriousA11yViolations(page, "mobile PWA shell");
  expect(await page.evaluate(() => "serviceWorker" in navigator)).toBe(true);
  expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);
  const manifestResponse = await page.request.get("/manifest.webmanifest");
  expect(manifestResponse.status()).toBe(200);
  const manifest = (await manifestResponse.json()) as {
    name: string;
    display: string;
    orientation: string;
    start_url: string;
    icons: Array<{ src: string; sizes: string }>;
  };
  expect(manifest.name).toBe("W-Pay Mobile Invoice Lookup");
  expect(manifest.display).toBe("standalone");
  expect(manifest.orientation).toBe("portrait");
  expect(manifest.start_url).toBe("/");
  expect(manifest.icons.length).toBeGreaterThanOrEqual(4);
  for (const icon of manifest.icons) {
    const response = await page.request.get(icon.src);
    expect(response.status(), `${icon.src} should be served`).toBe(200);
  }
});

test("rejects a malformed ?invoice= deep link at 360px without calling the API", async ({ page }) => {
  let apiCalls = 0;
  await page.route(`${API}/**`, (route) => {
    apiCalls += 1;
    return route.fulfill({ status: 500, body: "{}" });
  });
  await page.goto("/?invoice=not-an-invoice");
  await expect(page.locator('[role="alert"]')).toContainText(/not valid/i);
  await expect(page.getByRole("button", { name: "Copy payment link" })).toHaveCount(0);
  expect(apiCalls).toBe(0);
  await expectMobileForm(page);
  await expectNoSeriousA11yViolations(page, "mobile PWA validation error");
});
