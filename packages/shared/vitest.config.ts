import { defineConfig } from "vitest/config";
import { coverageOptions } from "../../vitest.coverage";

export default defineConfig({
  test: {
    coverage: coverageOptions({
      include: ["src/**/*.ts"],
      thresholds: { lines: 80, functions: 55, branches: 89, statements: 80 },
    }),
  },
});
