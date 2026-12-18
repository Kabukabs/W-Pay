import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const appDir = fileURLToPath(new URL("../", import.meta.url));
const repoDir = fileURLToPath(new URL("../../../", import.meta.url));
const manifest = JSON.parse(readFileSync(`${appDir}manifest.json`, "utf8"));
const packageJson = JSON.parse(readFileSync(`${appDir}package.json`, "utf8"));

function pngDimensions(path) {
  const bytes = readFileSync(path);
  expect(Array.from(bytes.subarray(0, 8)), `${path} PNG signature`).toEqual([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ]);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

describe("extension manifest and pages", () => {
  it("declares MV3, matching package version, entry points and valid icon files", () => {
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.name).toBe("W-Pay Invoice Helper");
    expect(manifest.version).toBe(packageJson.version);
    expect(manifest.description).toContain("Look up W-Pay invoice status");
    expect(manifest.action.default_popup).toBe("popup.html");
    expect(manifest.action.default_title).toBe("W-Pay");
    expect(manifest.options_ui).toEqual({ page: "options.html", open_in_tab: true });
    expect(manifest.background).toEqual({ service_worker: "background.js" });

    for (const [size, iconPath] of Object.entries(manifest.icons)) {
      expect(manifest.action.default_icon[size]).toBe(iconPath);
      const file = `${appDir}${iconPath}`;
      expect(existsSync(file), `${iconPath} exists`).toBe(true);
      expect(pngDimensions(file), `${iconPath} size`).toEqual({
        width: Number(size),
        height: Number(size),
      });
    }
    expect(Object.keys(manifest.icons).sort()).toEqual(["128", "16", "32", "48"]);

    for (const page of [manifest.action.default_popup, manifest.options_ui.page]) {
      expect(existsSync(`${appDir}${page}`), `${page} exists`).toBe(true);
    }
    expect(existsSync(`${appDir}src/${manifest.background.service_worker}`)).toBe(true);
  });

  it("requests only documented permissions and optional, per-origin host access", () => {
    expect(manifest.permissions).toEqual(["storage", "activeTab", "contextMenus"]);
    expect(manifest.optional_host_permissions).toEqual([
      "https://*/*",
      "http://localhost/*",
      "http://127.0.0.1/*",
    ]);
    expect(manifest.host_permissions).toBeUndefined();
    expect(manifest.content_scripts).toBeUndefined();
    expect(manifest.web_accessible_resources).toBeUndefined();

    const docs = readFileSync(`${repoDir}docs/EXTENSION.md`, "utf8");
    for (const permission of manifest.permissions) {
      expect(docs, `${permission} is documented`).toContain(`\`${permission}\``);
    }
    expect(docs).toContain("`optional_host_permissions`");
    for (const scope of manifest.optional_host_permissions) {
      expect(docs, `${scope} is documented`).toContain(scope);
    }

    const sources = readdirSync(`${appDir}src`)
      .filter((name) => name.endsWith(".js") && !name.endsWith(".test.js"))
      .map((name) => readFileSync(`${appDir}src/${name}`, "utf8"))
      .join("\n");
    expect(sources).toContain("chrome.storage.local");
    expect(sources).toContain("chrome.contextMenus");
    expect(sources).toContain("chrome.permissions");
    expect(sources).not.toContain("content_scripts");
  });

  it("renders accessible labels, buttons and script references in popup and options markup", () => {
    const popup = readFileSync(`${appDir}popup.html`, "utf8");
    expect(popup).toContain('lang="en"');
    expect(popup).toContain('<label for="api">API base URL</label>');
    expect(popup).toContain('<label for="web">Checkout origin</label>');
    expect(popup).toContain('<label for="number">Invoice number</label>');
    expect(popup).toContain('<button id="save"');
    expect(popup).toContain('<button id="lookup">Look up invoice</button>');
    expect(popup).toContain('id="result" aria-live="polite"');
    expect(popup).toContain('id="settings-error" class="error" role="alert"');
    expect(popup).toContain('id="settings-status" class="ok" role="status"');
    expect(popup).toContain('<script type="module" src="popup.js"></script>');
    expect(existsSync(`${appDir}src/popup.js`)).toBe(true);

    const options = readFileSync(`${appDir}options.html`, "utf8");
    expect(options).toContain('<label for="api">API base URL</label>');
    expect(options).toContain('<label for="web">Checkout origin</label>');
    expect(options).toContain('<button id="save"');
    expect(options).toContain('id="error" class="error" role="alert"');
    expect(options).toContain('id="status" class="ok" role="status"');
    expect(options).toContain('<script type="module" src="options.js"></script>');
    expect(existsSync(`${appDir}src/options.js`)).toBe(true);
  });
});

describe("extension build output", () => {
  it("copies the manifest, pages, scripts and icons into dist and keeps every reference valid", () => {
    const output = execFileSync(process.execPath, ["scripts/build.mjs"], {
      cwd: appDir,
      encoding: "utf8",
    });
    expect(output).toContain("extension built");

    const distDir = `${appDir}dist`;
    const builtManifest = JSON.parse(readFileSync(`${distDir}/manifest.json`, "utf8"));
    expect(builtManifest).toEqual(manifest);
    expect(readdirSync(distDir).sort()).toEqual([
      "background.js",
      "icons",
      "invoice-display.js",
      "manifest.json",
      "options.html",
      "options.js",
      "permissions.js",
      "popup.html",
      "popup.js",
      "settings.js",
    ]);

    for (const page of [manifest.action.default_popup, manifest.options_ui.page]) {
      expect(readFileSync(`${distDir}/${page}`, "utf8")).toBe(
        readFileSync(`${appDir}${page}`, "utf8"),
      );
    }
    for (const script of [
      "background.js",
      "popup.js",
      "options.js",
      "settings.js",
      "permissions.js",
      "invoice-display.js",
    ]) {
      expect(readFileSync(`${distDir}/${script}`, "utf8")).toBe(
        readFileSync(`${appDir}src/${script}`, "utf8"),
      );
    }
    for (const [size, iconPath] of Object.entries(builtManifest.icons)) {
      expect(readFileSync(`${distDir}/${iconPath}`)).toEqual(
        readFileSync(`${appDir}${iconPath}`),
      );
      expect(pngDimensions(`${distDir}/${iconPath}`)).toEqual({
        width: Number(size),
        height: Number(size),
      });
    }

    const popup = readFileSync(`${distDir}/popup.html`, "utf8");
    expect(popup).toContain('src="popup.js"');
    expect(existsSync(`${distDir}/popup.js`)).toBe(true);
    const options = readFileSync(`${distDir}/options.html`, "utf8");
    expect(options).toContain('src="options.js"');
    expect(existsSync(`${distDir}/options.js`)).toBe(true);
    expect(existsSync(`${distDir}/${manifest.background.service_worker}`)).toBe(true);
  });
});
