// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const popupHtml = readFileSync(resolve(process.cwd(), "popup.html"), "utf8");
const popupMarkup = (popupHtml.match(/<body>([\s\S]*)<\/body>/)?.[1] ?? "").replace(
  /<script[\s\S]*?<\/script>/g,
  "",
);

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

const fetchMock = vi.fn();

async function until(check) {
  let lastError;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      check();
      return;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
  throw lastError;
}

function response(status, body) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
  };
}

function createChromeMock(options = {}) {
  const data = {
    apiUrl: API_ORIGIN,
    webUrl: CHECKOUT_ORIGIN,
    settingsVersion: 2,
    ...options.storage,
  };
  const calls = {
    set: [],
    remove: [],
    contains: [],
    request: [],
  };
  return {
    data,
    calls,
    chrome: {
      storage: {
        local: {
          async get(keys) {
            if (Array.isArray(keys)) {
              const result = {};
              for (const key of keys) {
                if (key in data) result[key] = data[key];
              }
              return result;
            }
            if (typeof keys === "string") {
              return keys in data ? { [keys]: data[keys] } : {};
            }
            return { ...data };
          },
          async set(items) {
            calls.set.push(items);
            Object.assign(data, items);
          },
          async remove(key) {
            calls.remove.push(key);
            for (const name of Array.isArray(key) ? key : [key]) delete data[name];
          },
        },
      },
      permissions: {
        async contains({ origins }) {
          calls.contains.push(origins);
          return options.contains ?? false;
        },
        async request({ origins }) {
          calls.request.push(origins);
          return options.grant ?? true;
        },
      },
    },
  };
}

async function loadPopup(chromeOptions = {}) {
  document.body.innerHTML = popupMarkup;
  const mock = createChromeMock(chromeOptions);
  vi.stubGlobal("chrome", mock.chrome);
  vi.resetModules();
  await import("../src/popup.js");
  return mock;
}

function element(id) {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing #${id}`);
  return node;
}

function clickButton(label) {
  const button = Array.from(document.querySelectorAll("button")).find(
    (candidate) => candidate.textContent === label,
  );
  if (!button) throw new Error(`missing button ${label}`);
  button.click();
  return button;
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  document.body.innerHTML = "";
});

describe("extension popup", () => {
  it("renders the popup markup with labels and live regions and loads stored settings", async () => {
    const mock = await loadPopup();
    await until(() => expect(element("api").value).toBe(API_ORIGIN));

    expect(element("api").value).toBe(API_ORIGIN);
    expect(element("web").value).toBe(CHECKOUT_ORIGIN);
    expect(element("number").value).toBe("");
    expect(document.querySelector('label[for="api"]')?.textContent).toBe("API base URL");
    expect(document.querySelector('label[for="web"]')?.textContent).toBe("Checkout origin");
    expect(document.querySelector('label[for="number"]')?.textContent).toBe("Invoice number");
    expect(element("result").getAttribute("aria-live")).toBe("polite");
    expect(element("settings-error").getAttribute("role")).toBe("alert");
    expect(element("settings-status").getAttribute("role")).toBe("status");
    expect(Array.from(document.querySelectorAll("button")).map((button) => button.textContent)).toEqual([
      "Save settings",
      "Look up invoice",
    ]);
    expect(mock.calls.request).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows loading state, requests the exact API origin, renders the invoice and copies its checkout link", async () => {
    let resolveFetch;
    fetchMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveFetch = resolve;
      }),
    );
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const mock = await loadPopup();
    await until(() => expect(element("api").value).toBe(API_ORIGIN));

    element("number").value = ` ${INVOICE_NUMBER.toLowerCase()} `;
    const lookupButton = clickButton("Look up invoice");

    await until(() => expect(lookupButton.disabled).toBe(true));
    expect(lookupButton.getAttribute("aria-busy")).toBe("true");
    expect(element("result").textContent).toContain("Looking up");

    resolveFetch(response(200, INVOICE));
    await until(() => expect(element("result").textContent).toContain(INVOICE_NUMBER));

    expect(lookupButton.disabled).toBe(false);
    expect(fetchMock).toHaveBeenCalledWith(
      `${API_ORIGIN}/v1/invoices/public/${INVOICE_NUMBER}`,
    );
    expect(mock.calls.request).toEqual([[`${API_ORIGIN}/*`]]);
    expect(mock.calls.set).toContainEqual({ apiUrl: API_ORIGIN, settingsVersion: 2 });
    expect(element("result").textContent).toContain("Corner Shop");
    expect(element("result").textContent).toContain("0.123456");
    expect(element("result").textContent).toContain("Status: OPEN");
    expect(element("result").textContent).toContain("USDC");
    expect(element("result").textContent).toContain("Fee 0.003086 · Merchant receives 0.12037");

    const copyButton = clickButton("Copy checkout link");
    await until(() => expect(copyButton.textContent).toBe("Copied"));
    expect(writeText).toHaveBeenCalledWith(`${CHECKOUT_ORIGIN}/?invoice=${INVOICE_NUMBER}`);
    expect(mock.calls.set).toContainEqual({ webUrl: CHECKOUT_ORIGIN, settingsVersion: 2 });
    const copyStatus = copyButton.parentElement?.querySelector('[role="status"]');
    expect(copyStatus?.textContent).toBe("Checkout link copied to clipboard.");
  });

  it("validates settings and lookup input, saves normalized origins, and shows field errors", async () => {
    const mock = await loadPopup({ storage: { apiUrl: "", webUrl: "" } });
    await until(() => expect(element("api").value).toBe(""));

    clickButton("Look up invoice");
    await until(() => expect(element("result").textContent).toContain("Enter API base URL."));
    expect(element("api").getAttribute("aria-invalid")).toBe("true");
    expect(fetchMock).not.toHaveBeenCalled();

    element("api").value = `${API_ORIGIN}/`;
    element("number").value = "";
    clickButton("Look up invoice");
    await until(() => expect(element("result").textContent).toContain("Enter an invoice number."));

    element("api").value = "http://api.example.com";
    element("web").value = "https://pay.example.com/path";
    clickButton("Save settings");
    await until(() => expect(element("settings-error").textContent).toContain("must use https"));
    expect(element("settings-error").textContent).toContain("origin without a path");
    expect(element("api").getAttribute("aria-invalid")).toBe("true");
    expect(element("web").getAttribute("aria-invalid")).toBe("true");
    expect(mock.calls.set).toEqual([]);

    element("api").value = `${API_ORIGIN}/`;
    element("web").value = `${CHECKOUT_ORIGIN}/`;
    clickButton("Save settings");
    await until(() => expect(element("settings-status").textContent).toBe("Settings saved."));
    expect(element("api").value).toBe(API_ORIGIN);
    expect(element("web").value).toBe(CHECKOUT_ORIGIN);
    expect(mock.calls.set).toContainEqual({
      apiUrl: API_ORIGIN,
      webUrl: CHECKOUT_ORIGIN,
      settingsVersion: 2,
    });
  });

  it("reports host permission denial with an actionable message and does not fetch", async () => {
    const mock = await loadPopup({
      storage: { apiUrl: "https://api.denied.test", webUrl: CHECKOUT_ORIGIN },
      contains: false,
      grant: false,
    });
    await until(() => expect(element("api").value).toBe("https://api.denied.test"));

    element("number").value = INVOICE_NUMBER;
    const lookupButton = clickButton("Look up invoice");
    await until(() =>
      expect(element("result").textContent).toContain("Host access to https://api.denied.test was denied"),
    );
    expect(element("result").querySelector('[role="alert"]')?.textContent).toContain("Site access");
    expect(mock.calls.contains).toEqual([["https://api.denied.test/*"]]);
    expect(mock.calls.request).toEqual([["https://api.denied.test/*"]]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(lookupButton.disabled).toBe(false);
    expect(lookupButton.getAttribute("aria-busy")).toBeNull();
  });

  it("skips the permission prompt when the exact origin is already granted", async () => {
    const mock = await loadPopup({ contains: true });
    await until(() => expect(element("api").value).toBe(API_ORIGIN));
    fetchMock.mockResolvedValueOnce(response(200, INVOICE));

    element("number").value = INVOICE_NUMBER;
    clickButton("Look up invoice");
    await until(() => expect(element("result").textContent).toContain(INVOICE_NUMBER));

    expect(mock.calls.contains).toEqual([[`${API_ORIGIN}/*`]]);
    expect(mock.calls.request).toEqual([]);
  });

  it("reports not-found, HTTP and network errors without offering a copy action", async () => {
    const mock = await loadPopup();
    await until(() => expect(element("api").value).toBe(API_ORIGIN));

    fetchMock.mockResolvedValueOnce(response(404, { code: "NOT_FOUND" }));
    element("number").value = INVOICE_NUMBER;
    const lookupButton = clickButton("Look up invoice");
    await until(() =>
      expect(element("result").textContent).toContain(
        "Invoice not found. Check the invoice number and API URL.",
      ),
    );
    expect(element("result").querySelector("button")).toBeNull();
    expect(lookupButton.disabled).toBe(false);

    fetchMock.mockResolvedValueOnce(response(500, {}));
    lookupButton.click();
    await until(() => expect(element("result").textContent).toContain("Lookup failed (HTTP 500)."));

    fetchMock.mockRejectedValueOnce(new Error("network down"));
    lookupButton.click();
    await until(() => expect(element("result").textContent).toContain("network down"));

    mock.calls.request.length = 0;
    expect(mock.calls.request).toEqual([]);
  });

  it("blocks an invalid checkout origin before copy and reports a clipboard failure", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const mock = await loadPopup();
    await until(() => expect(element("api").value).toBe(API_ORIGIN));
    fetchMock.mockResolvedValueOnce(response(200, INVOICE));

    element("number").value = INVOICE_NUMBER;
    clickButton("Look up invoice");
    await until(() => expect(element("result").textContent).toContain(INVOICE_NUMBER));

    element("web").value = "";
    const copyButton = clickButton("Copy checkout link");
    await until(() => expect(copyButton.parentElement?.textContent).toContain("Enter checkout origin."));
    expect(element("web").getAttribute("aria-invalid")).toBe("true");
    expect(writeText).not.toHaveBeenCalled();
    expect(copyButton.textContent).toBe("Copy checkout link");

    element("web").value = CHECKOUT_ORIGIN;
    copyButton.click();
    await until(() => expect(copyButton.textContent).toBe("Copy failed"));
    expect(writeText).toHaveBeenCalledWith(`${CHECKOUT_ORIGIN}/?invoice=${INVOICE_NUMBER}`);
    const copyError = copyButton.parentElement?.querySelector('[role="alert"]');
    expect(copyError?.textContent).toContain("Could not copy the checkout link: denied");
    expect(mock.calls.set.filter((item) => "webUrl" in item)).toEqual([]);
  });

  it("auto-looks up a pending invoice from the context menu, removes it, and supports Enter lookup", async () => {
    fetchMock.mockResolvedValueOnce(response(200, INVOICE));
    const mock = await loadPopup({
      storage: { apiUrl: API_ORIGIN, webUrl: CHECKOUT_ORIGIN, pendingInvoice: INVOICE_NUMBER.toLowerCase() },
    });

    await until(() => expect(element("result").textContent).toContain(INVOICE_NUMBER));
    expect(element("number").value).toBe(INVOICE_NUMBER);
    expect(mock.calls.remove).toContain("pendingInvoice");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockResolvedValueOnce(response(200, INVOICE));
    element("number").value = INVOICE_NUMBER;
    element("number").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await until(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });
});
