import { defineConfig, devices } from "@playwright/test";

const apiUrl = "http://localhost:4100";
const build = "node tests/playwright/prepare.mjs";
const env = {
  NEXT_PUBLIC_API_URL: apiUrl,
  VITE_API_URL: apiUrl,
  VITE_CHECKOUT_URL: "http://localhost:3100",
  NEXT_TELEMETRY_DISABLED: "1",
};

export default defineConfig({
  testDir: "tests/playwright",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI
    ? [
        ["github"],
        ["html", { outputFolder: "playwright-report", open: "never" }],
      ]
    : "list",
  use: {
    trace: "retain-on-failure",
    // Container /dev/shm is often 64 MB; renderer pages can crash while loading dev chunks.
    launchOptions: { args: ["--disable-dev-shm-usage"] },
  },
  projects: [
    { name: "checkout", testMatch: /checkout\.spec\.ts/, use: { ...devices["Desktop Chrome"], baseURL: "http://localhost:3100" } },
    { name: "merchant", testMatch: /merchant\.spec\.ts/, use: { ...devices["Desktop Chrome"], baseURL: "http://localhost:3101" } },
    { name: "admin", testMatch: /admin\.spec\.ts/, use: { ...devices["Desktop Chrome"], baseURL: "http://localhost:3102" } },
    {
      name: "mobile",
      testMatch: /mobile\.spec\.ts/,
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 360, height: 800 },
        isMobile: true,
        hasTouch: true,
        baseURL: "http://localhost:3103",
      },
    },
    {
      name: "extension",
      testMatch: /extension\.spec\.ts/,
      use: { ...devices["Desktop Chrome"], baseURL: "http://localhost:3104" },
    },
    { name: "a11y", testMatch: /a11y\.spec\.ts/, use: { ...devices["Desktop Chrome"] } },
  ],
  webServer: [
    {
      // Production builds avoid dev-server compilation spikes and exercise the
      // split chunks and bundle budgets that ship.
      command: `${build} && pnpm --filter @wpay/web exec next start -p 3100`,
      url: "http://localhost:3100",
      timeout: 600_000,
      reuseExistingServer: !process.env.CI,
      env,
    },
    {
      command: `${build} && pnpm --filter @wpay/merchant-dashboard exec next start -p 3101`,
      url: "http://localhost:3101",
      timeout: 600_000,
      reuseExistingServer: !process.env.CI,
      env,
    },
    {
      command: `${build} && pnpm --filter @wpay/admin-dashboard exec next start -p 3102`,
      url: "http://localhost:3102",
      timeout: 600_000,
      reuseExistingServer: !process.env.CI,
      env,
    },
    {
      // Preview the production build so the manifest, icons and base-relative
      // asset paths shipped by `vite build` are what the browser tests load.
      command: `${build} && pnpm --filter @wpay/mobile exec vite preview --port 3103 --strictPort`,
      url: "http://localhost:3103",
      timeout: 300_000,
      reuseExistingServer: !process.env.CI,
      env,
    },
    {
      command: `${build} && pnpm --filter @wpay/extension build && node tests/playwright/static-server.mjs apps/extension/dist 3104`,
      url: "http://localhost:3104/popup.html",
      timeout: 300_000,
      reuseExistingServer: !process.env.CI,
      env,
    },
  ],
});
