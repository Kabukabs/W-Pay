/**
 * Builds the workspace packages and production apps the three browser servers
 * import, exactly once even though Playwright starts them concurrently.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");
const cacheDir = path.join(root, "node_modules/.cache");
const lock = path.join(cacheDir, "wpay-playwright-build.lock");
const done = path.join(cacheDir, "wpay-playwright-build.done");
const runId = process.env.WPAY_PLAYWRIGHT_BUILD_ID ?? "local";
fs.mkdirSync(cacheDir, { recursive: true });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const deadline = Date.now() + 10 * 60_000;
const pidFile = path.join(lock, "pid");

function ownerAlive() {
  try {
    const pid = Number(fs.readFileSync(pidFile, "utf8"));
    if (!Number.isInteger(pid) || pid <= 0) return false;
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== "ESRCH";
  }
}

while (true) {
  try {
    fs.mkdirSync(lock);
    fs.writeFileSync(pidFile, String(process.pid));
    break;
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    const stats = fs.statSync(lock, { throwIfNoEntry: false });
    if (!stats) continue;
    const age = Date.now() - stats.mtimeMs;
    if (age > 10 * 60_000 || !ownerAlive()) {
      fs.rmSync(lock, { recursive: true, force: true });
      continue;
    }
    if (Date.now() > deadline) throw new Error("timed out waiting for the build lock");
    await sleep(500);
  }
}

try {
  const build = spawnSync(
    "pnpm",
    [
      "exec",
      "turbo",
      "build",
      "--filter=@wpay/web...",
      "--filter=@wpay/merchant-dashboard...",
      "--filter=@wpay/admin-dashboard...",
      "--filter=@wpay/mobile...",
    ],
    { cwd: root, stdio: "inherit", shell: process.platform === "win32" },
  );
  if (build.status !== 0) process.exit(build.status ?? 1);
} finally {
  fs.rmSync(lock, { recursive: true, force: true });
}
