import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const publicDir = fileURLToPath(new URL("../public/", import.meta.url));
const rootDir = fileURLToPath(new URL("../", import.meta.url));
const manifest = JSON.parse(readFileSync(`${publicDir}manifest.webmanifest`, "utf8"));

function pngDimensions(path) {
  const bytes = readFileSync(path);
  expect(Array.from(bytes.subarray(0, 8)), `${path} PNG signature`).toEqual([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ]);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

describe("mobile PWA manifest and shell", () => {
  it("declares the installable standalone manifest used by the shell", () => {
    expect(manifest.id).toBe("/");
    expect(manifest.name).toBe("W-Pay Mobile Invoice Lookup");
    expect(manifest.short_name).toBe("W-Pay");
    expect(manifest.description).toContain("invoice lookup");
    expect(manifest.lang).toBe("en");
    expect(manifest.dir).toBe("ltr");
    expect(manifest.start_url).toBe("/");
    expect(manifest.scope).toBe("/");
    expect(manifest.display).toBe("standalone");
    expect(manifest.orientation).toBe("portrait");
    expect(manifest.background_color).toBe("#0b1020");
    expect(manifest.theme_color).toBe("#0b1020");
    expect(manifest.categories).toEqual(expect.arrayContaining(["finance", "business"]));
  });

  it("ships every declared icon with matching PNG dimensions and root-relative paths", () => {
    const byPurpose = new Map();
    for (const icon of manifest.icons) {
      expect(icon.src.startsWith("/"), icon.src).toBe(true);
      const file = `${publicDir}${icon.src.slice(1)}`;
      expect(existsSync(file), `${icon.src} exists`).toBe(true);
      byPurpose.set(`${icon.src}:${icon.purpose}`, icon);

      if (icon.type === "image/png") {
        const [width, height] = icon.sizes.split("x").map(Number);
        expect(pngDimensions(file), `${icon.src} dimensions`).toEqual({ width, height });
      } else {
        expect(icon.type).toBe("image/svg+xml");
        expect(readFileSync(file, "utf8")).toContain("<svg");
      }
    }

    expect(byPurpose.has("/icon-192.png:any")).toBe(true);
    expect(byPurpose.has("/icon-512.png:any")).toBe(true);
    expect(byPurpose.has("/icon-maskable-512.png:maskable")).toBe(true);
    expect(byPurpose.has("/wpay-icon.svg:any")).toBe(true);
  });

  it("links the manifest, icons and mobile viewport from index.html", () => {
    const html = readFileSync(`${rootDir}index.html`, "utf8");
    expect(html).toContain('<html lang="en">');
    expect(html).toContain('<meta name="viewport"');
    expect(html).toContain("width=device-width");
    expect(html).toContain(`<meta name="theme-color" content="${manifest.theme_color}" />`);
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
    expect(html).toContain('<link rel="icon" type="image/svg+xml" href="/wpay-icon.svg" />');
    expect(html).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png" />');
    expect(html).toContain("<title>W-Pay Mobile");
    expect(existsSync(`${publicDir}apple-touch-icon.png`)).toBe(true);
  });

  it("intentionally registers no service worker so stale invoice data is never cached", () => {
    const html = readFileSync(`${rootDir}index.html`, "utf8");
    const main = readFileSync(`${rootDir}src/main.tsx`, "utf8");
    const readme = readFileSync(`${rootDir}README.md`, "utf8");
    const publicFiles = readdirSync(publicDir);

    expect(html).not.toMatch(/serviceWorker/);
    expect(main).not.toMatch(/serviceWorker/);
    expect(publicFiles.some((name) => /^(sw|service-worker)\./.test(name))).toBe(false);
    expect(readme).toMatch(/does not\s+register a service worker/);
  });
});
