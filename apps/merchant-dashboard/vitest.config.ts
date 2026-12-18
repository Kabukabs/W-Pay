import { defineConfig } from "vitest/config";
import { coverageOptions } from "../../vitest.coverage";

export default defineConfig({
  test: {
    coverage: coverageOptions({
      include: ["src/**/*.{ts,tsx}"],
      thresholds: { lines: 4, functions: 31, branches: 54, statements: 4 },
    }),
  },
});
