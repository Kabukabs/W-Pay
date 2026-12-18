type CoverageThresholds = {
  100?: boolean;
  perFile?: boolean;
  autoUpdate?: boolean;
  statements?: number;
  functions?: number;
  branches?: number;
  lines?: number;
  [glob: string]: unknown;
};

export const coverageExclude = [
  "**/*.test.*",
  "**/*.spec.*",
  "**/__tests__/**",
  "**/node_modules/**",
  "**/dist/**",
  "**/.next/**",
  "**/coverage/**",
  "**/generated/**",
  "**/prisma/**",
  "**/*.d.ts",
  "**/next-env.d.ts",
  "**/*.config.*",
  "**/vitest.config.*",
  "**/*.stories.*",
];

/**
 * Shared Vitest coverage settings.
 *
 * Every package supplies its own source include paths and the global/per-file
 * floors that were measured on the current checkout. Reports use the same
 * reporters everywhere so CI can merge `coverage-summary.json` files.
 */
export function coverageOptions(options: {
  include: string[];
  thresholds: CoverageThresholds;
  exclude?: string[];
}) {
  return {
    provider: "v8" as const,
    all: true,
    include: options.include,
    exclude: [...coverageExclude, ...(options.exclude ?? [])],
    reporter: ["text", "json-summary", "json", "lcov", "html"],
    reportsDirectory: "coverage",
    reportOnFailure: true,
    thresholds: options.thresholds,
  };
}
