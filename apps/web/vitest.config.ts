import { defineConfig } from "vitest/config";
import { coverageOptions } from "../../vitest.coverage";

export default defineConfig({
  test: {
    coverage: coverageOptions({
      include: ["src/**/*.{ts,tsx}", "lib/**/*.ts"],
      thresholds: { lines: 33, functions: 61, branches: 77, statements: 33 },
    }),
  },
});
