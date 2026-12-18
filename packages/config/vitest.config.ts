import { defineConfig } from "vitest/config";
import { coverageOptions } from "../../vitest.coverage";

export default defineConfig({
  test: {
    coverage: coverageOptions({
      include: ["src/**/*.ts"],
      thresholds: { lines: 92, functions: 78, branches: 84, statements: 92 },
    }),
  },
});
