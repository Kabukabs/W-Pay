import { defineConfig } from "vitest/config";
import { coverageOptions } from "../../vitest.coverage";

export default defineConfig({
  test: {
    coverage: coverageOptions({
      include: ["src/**/*.ts"],
      thresholds: { lines: 73, functions: 53, branches: 78, statements: 73 },
    }),
  },
});
