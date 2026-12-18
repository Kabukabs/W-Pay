import { defineConfig } from "vitest/config";
import { coverageOptions } from "../../vitest.coverage";

export default defineConfig({
  test: {
    coverage: coverageOptions({
      include: ["src/**/*.{ts,tsx}"],
      thresholds: { lines: 23, functions: 57, branches: 73, statements: 23 },
    }),
  },
});
