#!/usr/bin/env node
/**
 * Ensures every workspace package with a test script actually has tests and
 * does not silently pass with `--passWithNoTests`.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const roots = ["apps", "packages", "tests"];
const testFilePattern = /\.(test|spec)\.(cjs|mjs|js|jsx|ts|tsx)$/;
const ignoredDirs = new Set(["node_modules", "dist", ".next", "coverage", ".turbo"]);

function findTestFiles(dir) {
  const files = [];
  if (!existsSync(dir)) return files;
  for (const name of readdirSync(dir)) {
    if (ignoredDirs.has(name)) continue;
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) {
      files.push(...findTestFiles(path));
    } else if (testFilePattern.test(name)) {
      files.push(path);
    }
  }
  return files;
}

const packages = [];
for (const root of roots) {
  if (!existsSync(root)) continue;
  for (const name of readdirSync(root).sort()) {
    const manifestPath = join(root, name, "package.json");
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (!manifest.scripts?.test) continue;
    const tests = findTestFiles(join(root, name)).sort();
    packages.push({
      dir: `${root}/${name}`,
      name: manifest.name,
      testScript: manifest.scripts.test,
      coverageScript: manifest.scripts["test:coverage"],
      tests,
    });
  }
}

const failures = [];
for (const pkg of packages) {
  if (pkg.testScript.includes("--passWithNoTests")) {
    failures.push(`${pkg.dir}: test script still uses --passWithNoTests`);
  }
  if (!pkg.coverageScript) {
    failures.push(`${pkg.dir}: missing test:coverage script`);
  }
  if (pkg.tests.length === 0) {
    failures.push(`${pkg.dir}: no test files found`);
  }
}

const rows = packages.map(
  (pkg) =>
    `| \`${pkg.name}\` | ${pkg.tests.length} | \`${pkg.testScript}\` | \`${pkg.coverageScript ?? "missing"}\` |`,
);
const markdown = [
  "## Test suite inventory",
  "",
  "| Package | Test files | Test script | Coverage script |",
  "| --- | ---: | --- | --- |",
  ...rows,
  "",
  `Checked ${packages.length} packages.`,
  "",
].join("\n");

console.log(markdown);
if (process.env.GITHUB_STEP_SUMMARY) {
  const { appendFileSync } = await import("node:fs");
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
}

if (failures.length > 0) {
  console.error("\nTest suite policy failures:");
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}
