import { defineConfig } from "vitest/config";
import { coverageOptions } from "../../vitest.coverage";

export default defineConfig({
  test: {
    coverage: coverageOptions({
      include: ["src/**/*.{ts,tsx,js,mjs}"],
      thresholds: { lines: 91, functions: 91, branches: 79, statements: 91 },
    }),
  },
});
