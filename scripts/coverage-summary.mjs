#!/usr/bin/env node
/**
 * Collects per-package Vitest coverage summaries into a markdown report and
 * optionally appends it to the GitHub Actions job summary.
 */
import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const roots = ["apps", "packages", "tests"];
const requireAll = process.argv.includes("--require-all");

function listPackages() {
  const packages = [];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    for (const name of readdirSync(root).sort()) {
      const manifestPath = join(root, name, "package.json");
      if (!existsSync(manifestPath)) continue;
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      if (!manifest.scripts?.["test:coverage"]) continue;
      packages.push({ dir: `${root}/${name}`, name: manifest.name });
    }
  }
  return packages;
}

function pct(entry) {
  return typeof entry?.pct === "number" ? entry.pct : 0;
}

const rows = [];
const missing = [];
const totals = { statements: 0, branches: 0, functions: 0, lines: 0 };
let packagesWithCoverage = 0;

for (const pkg of listPackages()) {
  const summaryPath = join(pkg.dir, "coverage", "coverage-summary.json");
  if (!existsSync(summaryPath)) {
    missing.push(pkg.dir);
    continue;
  }
  const summary = JSON.parse(readFileSync(summaryPath, "utf8"));
  const total = summary.total;
  if (!total) continue;
  const hasFiles = total.lines?.total > 0;
  if (hasFiles) packagesWithCoverage += 1;
  for (const metric of Object.keys(totals)) {
    totals[metric] += pct(total[metric]);
  }
  rows.push({
    name: pkg.name,
    statements: pct(total.statements),
    branches: pct(total.branches),
    functions: pct(total.functions),
    lines: pct(total.lines),
    files: total.lines?.total ?? 0,
  });
}

const lines = [
  "## Test coverage summary",
  "",
  "| Package | Statements | Branches | Functions | Lines |",
  "| --- | ---: | ---: | ---: | ---: |",
  ...rows.map(
    (row) =>
      `| \`${row.name}\` | ${row.statements.toFixed(2)}% | ${row.branches.toFixed(2)}% | ${row.functions.toFixed(2)}% | ${row.lines.toFixed(2)}% |`,
  ),
  "",
];

if (rows.length > 0) {
  lines.push(
    `Averages across ${packagesWithCoverage} packages with production source files are ${(
      totals.statements / rows.length
    ).toFixed(2)}% statements, ${(totals.branches / rows.length).toFixed(2)}% branches, ${(
      totals.functions / rows.length
    ).toFixed(2)}% functions and ${(totals.lines / rows.length).toFixed(2)}% lines.`,
  );
  lines.push("");
}
if (missing.length > 0) {
  lines.push(`Missing coverage summaries: ${missing.map((dir) => `\`${dir}\``).join(", ")}`);
  lines.push("");
}

const markdown = `${lines.join("\n")}\n`;
console.log(markdown);
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
}

if (rows.length === 0) {
  console.error("No coverage summaries were found.");
  process.exit(1);
}
if (requireAll && missing.length > 0) {
  console.error(`Coverage summaries missing for: ${missing.join(", ")}`);
  process.exit(1);
}
