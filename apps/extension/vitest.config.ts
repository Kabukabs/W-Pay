import { defineConfig } from "vitest/config";
import { coverageOptions } from "../../vitest.coverage";

export default defineConfig({
  test: {
    coverage: coverageOptions({
      include: ["src/**/*.js"],
      thresholds: { lines: 98, functions: 100, branches: 84, statements: 98 },
    }),
  },
});
