import { defineConfig } from "vitest/config";
import { coverageOptions } from "../../vitest.coverage";

// This package only contains cross-package integration tests and has no
// production source of its own, so there is nothing to gate with a threshold.
export default defineConfig({
  test: {
    coverage: coverageOptions({
      include: ["src/**/*.ts"],
      thresholds: { lines: 0, functions: 0, branches: 0, statements: 0 },
    }),
  },
});
