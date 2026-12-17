import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

for (const file of ["manifest.json", "popup.html", "options.html"]) {
  cpSync(join(root, file), join(dist, file));
}
for (const file of ["background.js", "popup.js", "options.js", "settings.js", "permissions.js", "invoice-display.js"]) {
  cpSync(join(root, "src", file), join(dist, file));
}
const icons = join(root, "icons");
if (!existsSync(icons)) throw new Error("missing extension icons directory");
cpSync(icons, join(dist, "icons"), { recursive: true });

const manifest = JSON.parse(readFileSync(join(dist, "manifest.json"), "utf8"));
const required = [
  manifest.action?.default_popup,
  manifest.options_ui?.page,
  manifest.background?.service_worker,
  ...Object.values(manifest.icons ?? {}),
  ...Object.values(manifest.action?.default_icon ?? {}),
].filter(Boolean);
for (const asset of new Set(required)) {
  if (!existsSync(join(dist, asset))) {
    throw new Error(`manifest references missing built asset: ${asset}`);
  }
}

console.log(`extension built -> ${dist}`);
