// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const optionsHtml = readFileSync(resolve(process.cwd(), "options.html"), "utf8");
const optionsMarkup = (optionsHtml.match(/<body>([\s\S]*)<\/body>/)?.[1] ?? "").replace(
  /<script[\s\S]*?<\/script>/g,
  "",
);

const API_ORIGIN = "https://api.wpay.test";
const CHECKOUT_ORIGIN = "https://wpay.test";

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

function element(id) {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing #${id}`);
  return node;
}

async function loadOptions(initial) {
  document.body.innerHTML = optionsMarkup;
  const data = { settingsVersion: 2, ...initial };
  const setCalls = [];
  const chrome = {
    storage: {
      local: {
        async get(keys) {
          const result = {};
          for (const key of keys) {
            if (key in data) result[key] = data[key];
          }
          return result;
        },
        async set(items) {
          setCalls.push(items);
          Object.assign(data, items);
        },
      },
    },
  };
  vi.stubGlobal("chrome", chrome);
  vi.resetModules();
  await import("../src/options.js");
  return { data, setCalls };
}

beforeEach(() => {
  document.body.innerHTML = "";
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  document.body.innerHTML = "";
});

describe("extension options page", () => {
  it("renders labelled settings fields and loads stored values", async () => {
    await loadOptions({ apiUrl: API_ORIGIN, webUrl: CHECKOUT_ORIGIN });
    await until(() => expect(element("api").value).toBe(API_ORIGIN));

    expect(element("web").value).toBe(CHECKOUT_ORIGIN);
    expect(document.querySelector('label[for="api"]')?.textContent).toBe("API base URL");
    expect(document.querySelector('label[for="web"]')?.textContent).toBe("Checkout origin");
    expect(document.querySelector('button[type="button"]')?.textContent).toBe("Save settings");
    expect(element("error").getAttribute("role")).toBe("alert");
    expect(element("status").getAttribute("role")).toBe("status");
  });

  it("saves normalized settings and marks invalid fields", async () => {
    const { data, setCalls } = await loadOptions({ apiUrl: "", webUrl: "" });
    await until(() => expect(element("api").value).toBe(""));

    element("api").value = "http://api.example.com";
    element("web").value = "https://checkout.example.com/path";
    element("save").click();
    await until(() => expect(element("error").textContent).toContain("must use https"));
    expect(element("error").textContent).toContain("origin without a path");
    expect(element("api").getAttribute("aria-invalid")).toBe("true");
    expect(element("web").getAttribute("aria-invalid")).toBe("true");
    expect(element("status").textContent).toBe("");
    expect(setCalls).toEqual([]);

    element("api").value = `${API_ORIGIN}/`;
    element("web").value = `${CHECKOUT_ORIGIN}/`;
    element("save").click();
    await until(() => expect(element("status").textContent).toBe("Settings saved."));
    expect(element("api").value).toBe(API_ORIGIN);
    expect(element("web").value).toBe(CHECKOUT_ORIGIN);
    expect(element("api").getAttribute("aria-invalid")).toBeNull();
    expect(element("web").getAttribute("aria-invalid")).toBeNull();
    expect(data).toEqual({
      apiUrl: API_ORIGIN,
      webUrl: CHECKOUT_ORIGIN,
      settingsVersion: 2,
    });
    expect(setCalls.length).toBe(1);
  });
});
