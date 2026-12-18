import swc from "unplugin-swc";
import { defineConfig } from "vitest/config";
import { coverageOptions } from "../../vitest.coverage";

/**
 * NestJS resolves constructor dependencies from `design:paramtypes` metadata,
 * which only TypeScript emits when `emitDecoratorMetadata` is on. Vitest's
 * default esbuild transform does not emit it, so anything that boots the Nest
 * container (e.g. the Postgres integration suite) needs the SWC transform.
 */
export default defineConfig({
  plugins: [
    swc.vite({
      module: { type: "es6" },
      jsc: {
        target: "es2021",
        parser: { syntax: "typescript", decorators: true },
        transform: { legacyDecorator: true, decoratorMetadata: true },
      },
    }),
  ],
  test: {
    // One process per file keeps Prisma and the Nest container from sharing
    // cross-test state.
    pool: "forks",
    poolOptions: { forks: { singleFork: true } },
    testTimeout: 30_000,
    hookTimeout: 60_000,
    coverage: coverageOptions({
      include: ["src/**/*.{ts,tsx,js,mjs}"],
      thresholds: {
        statements: 91,
        branches: 80,
        functions: 91,
        lines: 91,
        "src/config.ts": { statements: 93, branches: 77, functions: 100, lines: 93 },
        "src/audit.service.ts": { statements: 100, branches: 95, functions: 100, lines: 100 },
        "src/rate-limit.store.ts": { statements: 96, branches: 84, functions: 100, lines: 96 },
        "src/settlement-executor.ts": { statements: 90, branches: 84, functions: 100, lines: 90 },
        "src/modules/auth.ts": { statements: 88, branches: 82, functions: 91, lines: 88 },
        "src/modules/payments.ts": { statements: 93, branches: 80, functions: 100, lines: 93 },
        "src/modules/payment-links.ts": { statements: 69, branches: 84, functions: 55, lines: 69 },
        "src/modules/invoices.ts": { statements: 92, branches: 74, functions: 100, lines: 92 },
        "src/modules/merchants.ts": { statements: 93, branches: 75, functions: 100, lines: 93 },
        "src/modules/operations.ts": { statements: 96, branches: 82, functions: 94, lines: 96 },
        "src/modules/platform.ts": { statements: 93, branches: 82, functions: 98, lines: 93 },
        "src/webhooks/url-guard.ts": { statements: 93, branches: 81, functions: 90, lines: 93 },
        "src/webhooks/webhooks.service.ts": {
          statements: 88,
          branches: 69,
          functions: 90,
          lines: 88,
        },
      },
    }),
  },
});
