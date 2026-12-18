import { defineConfig } from "vitest/config";
import { coverageOptions } from "../../vitest.coverage";

export default defineConfig({
  test: {
    coverage: coverageOptions({
      include: ["src/**/*.{ts,tsx}"],
      thresholds: { lines: 94, functions: 94, branches: 90, statements: 94 },
    }),
  },
});
