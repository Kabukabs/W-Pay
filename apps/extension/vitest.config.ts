import { defineConfig } from "vitest/config";
import { coverageOptions } from "../../vitest.coverage";

export default defineConfig({
  test: {
    coverage: coverageOptions({
      include: ["src/**/*.js"],
      thresholds: { lines: 58, functions: 88, branches: 80, statements: 58 },
    }),
  },
});
