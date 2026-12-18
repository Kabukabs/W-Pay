import { defineConfig } from "vitest/config";
import { coverageOptions } from "../../vitest.coverage";

export default defineConfig({
  test: {
    coverage: coverageOptions({
      include: ["src/**/*.{ts,tsx}"],
      thresholds: { lines: 69, functions: 88, branches: 66, statements: 69 },
    }),
  },
});
