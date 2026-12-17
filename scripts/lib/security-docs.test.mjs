import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const root = path.resolve(import.meta.dirname, "../..");

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), "utf8");
}

const reportingDocs = [
  "SECURITY.md",
  "CODE_OF_CONDUCT.md",
  "README.md",
  "CONTRIBUTING.md",
  ".github/ISSUE_TEMPLATE/bug_report.yml",
  ".github/ISSUE_TEMPLATE/config.yml",
];

test("reporting docs contain no placeholder contacts or template notes", () => {
  for (const doc of reportingDocs) {
    const contents = read(doc);
    assert.doesNotMatch(contents, /wpay\.example/i, `${doc} still contains a placeholder address`);
    assert.doesNotMatch(
      contents,
      /replace before publishing/i,
      `${doc} still contains a template note`,
    );
  }
});

test("SECURITY.md documents private reporting, response times and safe harbour", () => {
  const contents = read("SECURITY.md");
  assert.match(contents, /https:\/\/github\.com\/Win-Pay\/W-Pay\/security\/advisories\/new/);
  assert.match(contents, /private vulnerability reporting/i);
  assert.match(contents, /72 hours/);
  assert.match(contents, /safe harbour/i);
  assert.match(contents, /## Scope/);
  assert.match(contents, /## Known issues and accepted risks/);
  assert.match(contents, /docs\/THREAT_MODEL\.md/);
});

test("CODE_OF_CONDUCT.md names a private enforcement mechanism", () => {
  const contents = read("CODE_OF_CONDUCT.md");
  assert.match(contents, /security\/advisories\/new/);
  assert.match(contents, /privately/i);
  assert.doesNotMatch(contents, /@wpay\.example/i);
});

test("issue templates direct vulnerabilities away from public issues", () => {
  const bugReport = read(".github/ISSUE_TEMPLATE/bug_report.yml");
  assert.match(bugReport, /security\/advisories\/new/);
  assert.match(bugReport, /public issue/i);
  const config = read(".github/ISSUE_TEMPLATE/config.yml");
  assert.match(config, /security\/advisories\/new/);
  assert.match(config, /private vulnerability reporting/i);
});
