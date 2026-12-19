import { defineConfig, devices } from "@playwright/test";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(path.join(process.cwd(), "package.json"));
const constants = require("./tests/fullstack/constants.cjs") as {
  PAYMENT_ROUTER_ID: string;
  MERCHANT_REGISTRY_ID: string;
  FEE_MANAGER_ID: string;
};

const apiUrl = "http://localhost:4100";
const build = "node tests/fullstack/prepare.mjs";
const chromium = devices["Desktop Chrome"];

const databaseUrl =
  process.env.DATABASE_URL ??
  "postgresql://wpay:wpay@localhost:5432/wpay?schema=public";
const redisUrl = process.env.REDIS_URL ?? "redis://localhost:6379";

const browserEnv = {
  NEXT_PUBLIC_API_URL: apiUrl,
  NEXT_PUBLIC_CHECKOUT_URL: "http://localhost:3100",
  NEXT_TELEMETRY_DISABLED: "1",
};

const apiEnv = {
  NODE_ENV: "test",
  DATABASE_URL: databaseUrl,
  REDIS_URL: redisUrl,
  JWT_SECRET: "fullstack-browser-e2e-secret-that-is-long-enough",
  STELLAR_NETWORK: "testnet",
  STELLAR_RPC_URL: "http://127.0.0.1:4200",
  CONTRACT_PAYMENT_ROUTER_ID: constants.PAYMENT_ROUTER_ID,
  CONTRACT_MERCHANT_REGISTRY_ID: constants.MERCHANT_REGISTRY_ID,
  CONTRACT_FEE_MANAGER_ID: constants.FEE_MANAGER_ID,
  API_PORT: "4100",
  API_PUBLIC_URL: apiUrl,
  WEB_PUBLIC_URL: "http://localhost:3100",
  CORS_ORIGINS: "http://localhost:3100,http://localhost:3101,http://localhost:3102",
  RATE_LIMIT_PER_MINUTE: "100000",
  LOGIN_MAX_ATTEMPTS: "1000",
  WEBHOOK_WORKER: "off",
  LOG_LEVEL: "warn",
  NEXT_TELEMETRY_DISABLED: "1",
};

export default defineConfig({
  testDir: "tests/fullstack",
  testMatch: /fullstack\.spec\.ts/,
  timeout: 120_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    ...chromium,
    launchOptions: { args: ["--disable-dev-shm-usage"] },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: [
    {
      command: "mkdir -p .logs && node tests/fullstack/stub-rpc.cjs > .logs/stub-rpc.log 2>&1",
      url: "http://127.0.0.1:4200/health",
      timeout: 30_000,
      reuseExistingServer: false,
    },
    {
      command: `${build} && mkdir -p .logs && node apps/api/dist/main.js > .logs/api.log 2>&1`,
      url: `${apiUrl}/v1/health/ready`,
      timeout: 360_000,
      reuseExistingServer: false,
      env: apiEnv,
    },
    {
      command: `${build} && mkdir -p .logs && pnpm --filter @wpay/web exec next dev -p 3100 > .logs/web.log 2>&1`,
      url: "http://localhost:3100",
      timeout: 360_000,
      reuseExistingServer: false,
      env: browserEnv,
    },
    {
      command: `${build} && mkdir -p .logs && pnpm --filter @wpay/merchant-dashboard exec next dev -p 3101 > .logs/merchant.log 2>&1`,
      url: "http://localhost:3101",
      timeout: 360_000,
      reuseExistingServer: false,
      env: browserEnv,
    },
    {
      command: `${build} && mkdir -p .logs && pnpm --filter @wpay/admin-dashboard exec next dev -p 3102 > .logs/admin.log 2>&1`,
      url: "http://localhost:3102",
      timeout: 360_000,
      reuseExistingServer: false,
      env: browserEnv,
    },
  ],
});
