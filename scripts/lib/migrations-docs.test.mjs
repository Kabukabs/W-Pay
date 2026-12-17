import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const root = path.resolve(import.meta.dirname, "../..");
const migrationsDir = path.join(root, "packages/database/prisma/migrations");

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), "utf8");
}

const migrationNames = fs
  .readdirSync(migrationsDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

const operationalDocs = [
  "docs/INSTALL.md",
  "docs/DEPLOYMENT.md",
  "docs/VERCEL.md",
  "docs/API.md",
  "DEPLOYMENTS.md",
  "docs/MIGRATIONS.md",
];

test("repository has the documented ten migrations", () => {
  assert.equal(migrationNames.length, 10, `unexpected migration set: ${migrationNames.join(", ")}`);
  assert.equal(migrationNames[0], "0001_init");
  assert.equal(migrationNames.at(-1), "0010_refresh_token_rotated_at");
});

test("operational docs reference 0010 and avoid stale counts", () => {
  const stalePatterns = [
    /\b9 migrations\b/i,
    /has 9 migrations/i,
    /confirm 9 applied migrations/i,
    /0001_init\s+…\s+0009_payment_links/,
    /0001_init\s+\.\.\.\s+0009_payment_links/,
  ];
  for (const doc of operationalDocs) {
    const contents = read(doc);
    assert.match(contents, /0010_notification_events/, `${doc} must mention migration 0010_notification_events`);
    assert.match(contents, /\b10\b/, `${doc} must state the current 10-migration count`);
    for (const pattern of stalePatterns) {
      assert.doesNotMatch(contents, pattern, `${doc} still contains stale migration text: ${pattern}`);
    }
  }
});

test("hosted status docs name all pending migrations", () => {
  for (const doc of ["docs/DEPLOYMENT.md", "docs/VERCEL.md", "docs/API.md", "DEPLOYMENTS.md"]) {
    const contents = read(doc);
    const flat = contents.replace(/\s+/g, " ");
    assert.match(flat, /0008_settlement_automation/, `${doc} must mention 0008_settlement_automation`);
    assert.match(flat, /0009_payment_links/, `${doc} must mention 0009_payment_links`);
    assert.match(flat, /0010_notification_events/, `${doc} must mention 0010_notification_events`);
    assert.match(flat, /7 migrations|migrated at 7/, `${doc} must state the hosted 7-migration baseline`);
    assert.match(flat, /pending|not\*{0,2}\s+applied/i, `${doc} must mark pending migrations on hosted`);
  }
});

test("canonical migration runbook contains the verification checklist and its commands", () => {
  const runbook = read("docs/MIGRATIONS.md");
  for (const name of migrationNames) {
    assert.ok(runbook.includes(name), `docs/MIGRATIONS.md must list ${name}`);
  }
  for (const fragment of [
    "prisma migrate status",
    "0008_settlement_automation",
    "0009_payment_links",
    "0010_notification_events",
    "Notification",
    "dedupeKey",
    "_prisma_migrations",
    "PaymentLink",
    "/v1/payment-links",
    "/v1/invoices/public/",
    "/v1/admin/settlements/automation",
    "/v1/assets",
  ]) {
    assert.ok(runbook.includes(fragment), `docs/MIGRATIONS.md must include ${fragment}`);
  }
});
