import { expect, test, type Page } from "@playwright/test";
import {
  expectNoSeriousA11yViolations,
  expectTouchTarget,
} from "./helpers";

const API_ORIGIN = "https://api.wpay.test";
const CHECKOUT_ORIGIN = "https://wpay.test";
const INVOICE_NUMBER = "INV-202612-A1B2C3D4E5F60718";

const INVOICE = {
  number: INVOICE_NUMBER,
  token: "CUSDC",
  amount: "123456",
  fee: "3086",
  net: "120370",
  status: "OPEN",
  dueAt: "2026-12-31T12:00:00.000Z",
  merchantName: "Corner Shop",
  merchantWebsite: "https://shop.example",
  merchantDescription: "Coffee and snacks",
  asset: {
    network: "testnet",
    token: "CUSDC",
    code: "USDC",
    issuer: "GISSUERADDRESS",
    contractId: "CUSDC",
    type: "credit_alphanum4",
    decimals: 6,
    verified: true,
    riskLevel: "low",
    trustlineRequired: true,
    label: "USD Coin",
  },
};

interface ExtensionState {
  setCalls: Array<Record<string, unknown>>;
  removeCalls: Array<string | string[]>;
  permissionContains: string[][];
  permissionRequests: string[][];
  copied: string[];
}

interface ExtensionMockOptions {
  storage?: Record<string, unknown>;
  contains?: boolean;
  grant?: boolean;
  clipboardReject?: boolean;
}

async function installExtensionMock(
  page: Page,
  options: ExtensionMockOptions = {},
): Promise<void> {
  await page.addInitScript(
    ({ initial, contains, grant, clipboardReject }) => {
      const data: Record<string, unknown> = { ...initial };
      const state: ExtensionState = {
        setCalls: [],
        removeCalls: [],
        permissionContains: [],
        permissionRequests: [],
        copied: [],
      };
      (window as unknown as { __extensionState: ExtensionState }).__extensionState = state;
      (window as unknown as { chrome: unknown }).chrome = {
        storage: {
          local: {
            get: async (keys: string[] | string) => {
              if (Array.isArray(keys)) {
                const result: Record<string, unknown> = {};
                for (const key of keys) {
                  if (key in data) result[key] = data[key];
                }
                return result;
              }
              return keys in data ? { [keys]: data[keys] } : {};
            },
            set: async (items: Record<string, unknown>) => {
              state.setCalls.push(items);
              Object.assign(data, items);
            },
            remove: async (key: string | string[]) => {
              state.removeCalls.push(key);
              for (const name of Array.isArray(key) ? key : [key]) delete data[name];
            },
          },
        },
        permissions: {
          contains: async ({ origins }: { origins: string[] }) => {
            state.permissionContains.push(origins);
            return contains;
          },
          request: async ({ origins }: { origins: string[] }) => {
            state.permissionRequests.push(origins);
            return grant;
          },
        },
      };
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            if (clipboardReject) throw new Error("clipboard denied");
            state.copied.push(text);
          },
        },
      });
    },
    {
      initial: options.storage ?? {},
      contains: options.contains ?? false,
      grant: options.grant ?? true,
      clipboardReject: options.clipboardReject ?? false,
    },
  );
}

async function extensionState(page: Page): Promise<ExtensionState> {
  return page.evaluate(
    () => (window as unknown as { __extensionState: ExtensionState }).__extensionState,
  );
}

async function mockApi(page: Page, delayMs = 0): Promise<void> {
  await page.route(`${API_ORIGIN}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const headers = {
      "content-type": "application/json",
      "access-control-allow-origin": "*",
    };
    if (path === `/v1/invoices/public/${INVOICE_NUMBER}`) {
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
      return route.fulfill({ status: 200, headers, body: JSON.stringify(INVOICE) });
    }
    if (path === "/v1/invoices/public/INV-202612-SERVER500") {
      return route.fulfill({ status: 500, headers, body: JSON.stringify({ code: "ERROR" }) });
    }
    return route.fulfill({
      status: 404,
      headers,
      body: JSON.stringify({ code: "NOT_FOUND", message: "Invoice was not found" }),
    });
  });
}

test("popup loads settings, looks up an invoice, requests host access and copies the checkout link", async ({
  page,
}) => {
  await installExtensionMock(page, {
    storage: {
      apiUrl: API_ORIGIN,
      webUrl: CHECKOUT_ORIGIN,
      settingsVersion: 2,
    },
  });
  await mockApi(page, 200);
  const apiRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().startsWith(`${API_ORIGIN}/`)) apiRequests.push(request.url());
  });

  await page.goto("/popup.html");
  await expect(page.getByLabel("API base URL")).toHaveValue(API_ORIGIN);
  await expect(page.getByLabel("Checkout origin")).toHaveValue(CHECKOUT_ORIGIN);
  await expect(page.getByLabel("Invoice number")).toHaveValue("");
  await expect(page.locator("#result")).toBeEmpty();
  await expectNoSeriousA11yViolations(page, "extension popup initial");

  const numberInput = page.getByLabel("Invoice number");
  const lookupButton = page.getByRole("button", { name: "Look up invoice" });
  const saveButton = page.getByRole("button", { name: "Save settings" });
  await expectTouchTarget(numberInput, "extension invoice input", 24);
  await expectTouchTarget(lookupButton, "extension lookup button");
  await expectTouchTarget(saveButton, "extension save button");

  await numberInput.fill(` ${INVOICE_NUMBER.toLowerCase()} `);
  await lookupButton.click();
  await expect(lookupButton).toBeDisabled();
  await expect(page.locator("#result")).toContainText("Looking up");
  await expect(page.locator("#result")).toContainText(INVOICE_NUMBER);
  await expect(numberInput).toHaveValue(INVOICE_NUMBER);
  await expect(page.locator("#result")).toContainText("Corner Shop");
  await expect(page.locator("#result")).toContainText("0.123456");
  await expect(page.locator("#result")).toContainText("Status: OPEN");
  await expect(page.locator("#result")).toContainText("USDC");
  await expectNoSeriousA11yViolations(page, "extension popup result");

  expect(apiRequests).toContain(`${API_ORIGIN}/v1/invoices/public/${INVOICE_NUMBER}`);
  const state = await extensionState(page);
  expect(state.permissionRequests).toEqual([[`${API_ORIGIN}/*`]]);
  expect(state.setCalls).toContainEqual({ apiUrl: API_ORIGIN, settingsVersion: 2 });

  const copyButton = page.getByRole("button", { name: "Copy checkout link" });
  await expectTouchTarget(copyButton, "extension copy button");
  await copyButton.click();
  await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
  await expect(page.locator("#result [role='status']")).toContainText(
    "Checkout link copied to clipboard.",
  );
  const afterCopy = await extensionState(page);
  expect(afterCopy.copied).toEqual([`${CHECKOUT_ORIGIN}/?invoice=${INVOICE_NUMBER}`]);
  expect(afterCopy.setCalls).toContainEqual({ webUrl: CHECKOUT_ORIGIN, settingsVersion: 2 });
});

test("popup validates origins, reports permission denial and saves normalized settings", async ({
  page,
}) => {
  await installExtensionMock(page, {
    storage: { apiUrl: "https://api.denied.test", webUrl: "", settingsVersion: 2 },
    contains: false,
    grant: false,
  });
  const deniedRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().startsWith("https://api.denied.test/")) deniedRequests.push(request.url());
  });

  await page.goto("/");
  await expect(page.getByLabel("API base URL")).toHaveValue("https://api.denied.test");
  const numberInput = page.getByLabel("Invoice number");
  await numberInput.fill(INVOICE_NUMBER);
  await page.getByRole("button", { name: "Look up invoice" }).click();

  await expect(page.locator("#result [role='alert']")).toContainText(
    "Host access to https://api.denied.test was denied",
  );
  await expect(page.locator("#result [role='alert']")).toContainText("Site access");
  await expect(page.getByRole("button", { name: "Look up invoice" })).toBeEnabled();
  expect(deniedRequests).toEqual([]);
  const deniedState = await extensionState(page);
  expect(deniedState.permissionContains).toEqual([["https://api.denied.test/*"]]);
  expect(deniedState.permissionRequests).toEqual([["https://api.denied.test/*"]]);

  const apiInput = page.getByLabel("API base URL");
  const webInput = page.getByLabel("Checkout origin");
  await apiInput.fill("http://api.example.com");
  await webInput.fill("https://pay.example.com/path");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.locator("#settings-error")).toContainText("must use https");
  await expect(page.locator("#settings-error")).toContainText("origin without a path");
  await expect(apiInput).toHaveAttribute("aria-invalid", "true");
  await expect(webInput).toHaveAttribute("aria-invalid", "true");
  expect((await extensionState(page)).setCalls).toEqual([]);

  await apiInput.fill(`${API_ORIGIN}/`);
  await webInput.fill(`${CHECKOUT_ORIGIN}/`);
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.locator("#settings-status")).toHaveText("Settings saved.");
  await expect(apiInput).toHaveValue(API_ORIGIN);
  await expect(webInput).toHaveValue(CHECKOUT_ORIGIN);
  await expect(apiInput).not.toHaveAttribute("aria-invalid", "true");
  expect((await extensionState(page)).setCalls).toContainEqual({
    apiUrl: API_ORIGIN,
    webUrl: CHECKOUT_ORIGIN,
    settingsVersion: 2,
  });
});

test("popup reports not-found, HTTP and clipboard errors without a false success", async ({
  page,
}) => {
  await installExtensionMock(page, {
    storage: { apiUrl: API_ORIGIN, webUrl: CHECKOUT_ORIGIN, settingsVersion: 2 },
    clipboardReject: true,
  });
  await mockApi(page);

  await page.goto("/popup.html");
  const numberInput = page.getByLabel("Invoice number");
  const lookupButton = page.getByRole("button", { name: "Look up invoice" });

  await numberInput.fill("INV-202612-BADBAD");
  await lookupButton.click();
  await expect(page.locator("#result [role='alert']")).toContainText(
    "Invoice not found. Check the invoice number and API URL.",
  );
  await expect(page.getByRole("button", { name: "Copy checkout link" })).toHaveCount(0);

  await numberInput.fill("INV-202612-SERVER500");
  await lookupButton.click();
  await expect(page.locator("#result [role='alert']")).toContainText("Lookup failed (HTTP 500).");

  await numberInput.fill(INVOICE_NUMBER);
  await lookupButton.click();
  const copyButton = page.getByRole("button", { name: "Copy checkout link" });
  await expect(copyButton).toBeVisible();
  await copyButton.click();
  await expect(page.getByRole("button", { name: "Copy failed" })).toBeVisible();
  await expect(page.locator("#result [role='alert']")).toContainText(
    "Could not copy the checkout link: clipboard denied",
  );
  expect((await extensionState(page)).copied).toEqual([]);
});

test("options page loads and saves validated origins with accessible status", async ({ page }) => {
  await installExtensionMock(page, {
    storage: { apiUrl: API_ORIGIN, webUrl: CHECKOUT_ORIGIN, settingsVersion: 2 },
  });

  await page.goto("/options.html");
  const apiInput = page.getByLabel("API base URL");
  const webInput = page.getByLabel("Checkout origin");
  await expect(apiInput).toHaveValue(API_ORIGIN);
  await expect(webInput).toHaveValue(CHECKOUT_ORIGIN);
  await expectNoSeriousA11yViolations(page, "extension options initial");

  await apiInput.fill("http://api.example.com");
  await webInput.fill("https://checkout.example.com/path");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.locator("#error")).toContainText("must use https");
  await expect(page.locator("#error")).toContainText("origin without a path");
  await expect(apiInput).toHaveAttribute("aria-invalid", "true");
  expect((await extensionState(page)).setCalls).toEqual([]);

  await apiInput.fill(`${API_ORIGIN}/`);
  await webInput.fill(`${CHECKOUT_ORIGIN}/`);
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.locator("#status")).toHaveText("Settings saved.");
  await expect(apiInput).toHaveValue(API_ORIGIN);
  await expect(webInput).toHaveValue(CHECKOUT_ORIGIN);
  await expect(apiInput).not.toHaveAttribute("aria-invalid", "true");
  expect((await extensionState(page)).setCalls).toContainEqual({
    apiUrl: API_ORIGIN,
    webUrl: CHECKOUT_ORIGIN,
    settingsVersion: 2,
  });
});

test("serves the built MV3 manifest, pages, scripts and icons", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Look up invoice" })).toBeVisible();

  const manifestResponse = await page.request.get("/manifest.json");
  expect(manifestResponse.status()).toBe(200);
  const manifest = (await manifestResponse.json()) as {
    manifest_version: number;
    name: string;
    version: string;
    action: { default_popup: string; default_icon: Record<string, string> };
    background: { service_worker: string };
    options_ui: { page: string; open_in_tab: boolean };
    permissions: string[];
    optional_host_permissions: string[];
    host_permissions?: string[];
    icons: Record<string, string>;
  };
  expect(manifest.manifest_version).toBe(3);
  expect(manifest.name).toBe("W-Pay Invoice Helper");
  expect(manifest.action.default_popup).toBe("popup.html");
  expect(manifest.background.service_worker).toBe("background.js");
  expect(manifest.options_ui).toEqual({ page: "options.html", open_in_tab: true });
  expect(manifest.permissions).toEqual(["storage", "activeTab", "contextMenus"]);
  expect(manifest.optional_host_permissions).toEqual([
    "https://*/*",
    "http://localhost/*",
    "http://127.0.0.1/*",
  ]);
  expect(manifest.host_permissions).toBeUndefined();

  const assets = [
    manifest.action.default_popup,
    manifest.options_ui.page,
    manifest.background.service_worker,
    "popup.js",
    "options.js",
    "settings.js",
    "permissions.js",
    "invoice-display.js",
    ...Object.values(manifest.icons),
  ];
  for (const asset of new Set(assets)) {
    const response = await page.request.get(`/${asset}`);
    expect(response.status(), `${asset} should be served from dist`).toBe(200);
  }
  for (const icon of Object.values(manifest.icons)) {
    const response = await page.request.get(`/${icon}`);
    expect(response.headers()["content-type"]).toContain("image/png");
  }
});
