import { defineConfig } from "vitest/config";
import { coverageOptions } from "../../vitest.coverage";

export default defineConfig({
  esbuild: { jsx: "automatic" },
  test: {
    environment: "happy-dom",
    coverage: coverageOptions({
      include: ["src/**/*.{ts,tsx}"],
      thresholds: { lines: 2, functions: 40, branches: 44, statements: 2 },
    }),
  },
});
