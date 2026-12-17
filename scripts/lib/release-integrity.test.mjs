import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  REQUIRED_WORKFLOWS,
  evaluateImagePresence,
  evaluateRequiredChecks,
  formatDeploySummary,
  parseAttestationOutput,
  validateImageDigests,
  validateReleaseInputs,
  verifyProvenanceOutput,
} from "./release-integrity.mjs";

const SHA = "a".repeat(40);
const OTHER_SHA = "b".repeat(40);
const DIGEST = `sha256:${"c".repeat(64)}`;

const run = (overrides = {}) => ({
  head_sha: SHA,
  path: ".github/workflows/ci.yml",
  name: "CI",
  status: "completed",
  conclusion: "success",
  html_url: "https://github.com/Win-Pay/W-Pay/actions/runs/1",
  ...overrides,
});

const greenRuns = () => [
  run(),
  run({
    path: ".github/workflows/security.yml",
    name: "Security",
    html_url: "https://github.com/Win-Pay/W-Pay/actions/runs/2",
  }),
];

const provenanceStatement = (overrides = {}) => ({
  _type: "https://in-toto.io/Statement/v1",
  subject: [{ name: "ghcr.io/win-pay/wpay-api", digest: { sha256: DIGEST.slice(7) } }],
  predicateType: "https://slsa.dev/provenance/v1",
  predicate: {
    buildDefinition: {
      buildType: "https://slsa-framework.github.io/github-actions-buildtypes/workflow/v1",
      externalParameters: {
        workflow: {
          ref: "refs/heads/main",
          repository: "https://github.com/Win-Pay/W-Pay",
          path: ".github/workflows/deploy.yml",
        },
      },
      resolvedDependencies: [
        {
          uri: "git+https://github.com/Win-Pay/W-Pay@refs/heads/main",
          digest: { gitCommit: SHA },
        },
      ],
    },
    runDetails: {
      builder: { id: `https://github.com/Win-Pay/W-Pay/.github/workflows/deploy.yml@refs/heads/main` },
    },
  },
  ...overrides,
});

const provenanceOptions = {
  repository: "Win-Pay/W-Pay",
  commit: SHA,
  digest: DIGEST,
  workflow: ".github/workflows/deploy.yml",
};

test("accepts matching build inputs and rejects malformed or mismatched SHAs", () => {
  assert.equal(validateReleaseInputs({ commitSha: SHA, checkedOutSha: SHA }).ok, true);
  assert.equal(
    validateReleaseInputs({ commitSha: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", checkedOutSha: SHA })
      .commitSha,
    SHA,
  );
  for (const bad of [
    { commitSha: "abc123", checkedOutSha: SHA },
    { commitSha: "z".repeat(40), checkedOutSha: SHA },
    { commitSha: OTHER_SHA, checkedOutSha: SHA },
    { commitSha: "", checkedOutSha: SHA },
  ]) {
    assert.equal(validateReleaseInputs(bad).ok, false);
  }
});

test("existing-image mode allows an older verified commit but still requires a full SHA", () => {
  assert.equal(
    validateReleaseInputs({
      commitSha: OTHER_SHA,
      checkedOutSha: SHA,
      useExistingImages: true,
    }).ok,
    true,
  );
  assert.equal(
    validateReleaseInputs({ commitSha: "main", checkedOutSha: SHA, useExistingImages: true }).ok,
    false,
  );
});

test("break-glass requires an explicit approval", () => {
  assert.equal(
    validateReleaseInputs({
      commitSha: SHA,
      checkedOutSha: SHA,
      breakGlass: true,
      breakGlassApproval: "Approved by @maintainer in issue #1",
    }).ok,
    true,
  );
  assert.equal(
    validateReleaseInputs({
      commitSha: SHA,
      checkedOutSha: SHA,
      breakGlass: true,
      breakGlassApproval: "",
    }).ok,
    false,
  );
});

test("green required checks for the exact commit pass with run URLs", () => {
  const result = evaluateRequiredChecks({ runs: greenRuns(), commitSha: SHA });
  assert.equal(result.ok, true);
  assert.equal(result.bypassed, false);
  assert.deepEqual(
    result.results.map((entry) => [entry.name, entry.status]),
    [
      ["CI", "success"],
      ["Security", "success"],
    ],
  );
  assert.match(result.results[0].url, /actions\/runs\/1$/);
});

test("failed, pending, missing and wrong-commit checks block the deploy", () => {
  const cases = [
    [run({ conclusion: "failure" }), run({ path: ".github/workflows/security.yml", name: "Security" })],
    [run({ status: "in_progress", conclusion: null }), run({ path: ".github/workflows/security.yml" })],
    [run({ path: ".github/workflows/security.yml" })],
    [run({ head_sha: OTHER_SHA }), run({ path: ".github/workflows/security.yml", head_sha: OTHER_SHA })],
    [],
    undefined,
  ];
  for (const runs of cases) {
    const result = evaluateRequiredChecks({ runs, commitSha: SHA });
    assert.equal(result.ok, false);
    assert.equal(result.bypassed, false);
  }
  const pending = evaluateRequiredChecks({
    runs: [run({ status: "queued", conclusion: null }), run({ path: ".github/workflows/security.yml" })],
    commitSha: SHA,
  });
  assert.equal(pending.results.find((entry) => entry.name === "CI").status, "pending");
  const failed = evaluateRequiredChecks({
    runs: [run({ conclusion: "cancelled" }), run({ path: ".github/workflows/security.yml" })],
    commitSha: SHA,
    requiredWorkflows: REQUIRED_WORKFLOWS,
  });
  assert.equal(failed.results.find((entry) => entry.name === "CI").status, "failed");
});

test("break-glass passes failing checks only with a recorded approval", () => {
  const red = [run({ conclusion: "failure" }), run({ path: ".github/workflows/security.yml" })];
  const without = evaluateRequiredChecks({ runs: red, commitSha: SHA, breakGlass: true, approval: "" });
  assert.equal(without.ok, false);
  const withApproval = evaluateRequiredChecks({
    runs: red,
    commitSha: SHA,
    breakGlass: true,
    approval: "Approved by @maintainer in issue #1",
  });
  assert.equal(withApproval.ok, true);
  assert.equal(withApproval.bypassed, true);
  assert.match(withApproval.reason, /bypassed/);
  assert.equal(withApproval.results.find((entry) => entry.name === "CI").status, "failed");
});

test("build mode refuses existing image tags and existing mode requires them", () => {
  assert.equal(evaluateImagePresence({ mode: "build", present: [] }).ok, true);
  const collision = evaluateImagePresence({ mode: "build", present: ["api"] });
  assert.equal(collision.ok, false);
  assert.match(collision.reason, /already exists/);

  assert.equal(
    evaluateImagePresence({ mode: "existing", present: ["api", "indexer", "web", "merchant-dashboard", "admin-dashboard"] }).ok,
    true,
  );
  assert.equal(evaluateImagePresence({ mode: "existing", present: ["api"] }).ok, false);
  assert.equal(evaluateImagePresence({ mode: "unknown", present: [] }).ok, false);
});

test("image digests must be complete sha256 values", () => {
  const valid = {
    api: DIGEST,
    indexer: DIGEST,
    web: DIGEST,
    "merchant-dashboard": DIGEST,
    "admin-dashboard": DIGEST,
  };
  assert.equal(validateImageDigests(valid).ok, true);
  assert.equal(validateImageDigests({ ...valid, web: "latest" }).ok, false);
  assert.equal(validateImageDigests({ ...valid, api: undefined }).ok, false);
  assert.equal(validateImageDigests(null).ok, false);
});

test("valid SLSA provenance binds digest, workflow, repository and commit", () => {
  const envelope = Buffer.from(JSON.stringify(provenanceStatement())).toString("base64");
  const output = `${JSON.stringify({ payloadType: "application/vnd.in-toto+json", payload: envelope })}\n`;
  assert.equal(parseAttestationOutput(output).length, 1);
  assert.equal(verifyProvenanceOutput(output, provenanceOptions).ok, true);
  assert.equal(verifyProvenanceOutput(JSON.stringify(provenanceStatement()), provenanceOptions).ok, true);
});

test("provenance verification rejects wrong commit, repository, workflow, digest and empty output", () => {
  const encode = (statement) =>
    `${JSON.stringify({
      payloadType: "application/vnd.in-toto+json",
      payload: Buffer.from(JSON.stringify(statement)).toString("base64"),
    })}\n`;

  assert.equal(verifyProvenanceOutput("", provenanceOptions).ok, false);
  assert.equal(verifyProvenanceOutput("not json", provenanceOptions).ok, false);
  assert.equal(
    verifyProvenanceOutput(encode(provenanceStatement()), { ...provenanceOptions, commit: OTHER_SHA })
      .ok,
    false,
  );
  assert.equal(
    verifyProvenanceOutput(encode(provenanceStatement()), {
      ...provenanceOptions,
      repository: "Other/Repo",
    }).ok,
    false,
  );
  assert.equal(
    verifyProvenanceOutput(encode(provenanceStatement()), {
      ...provenanceOptions,
      workflow: ".github/workflows/other.yml",
    }).ok,
    false,
  );
  assert.equal(
    verifyProvenanceOutput(encode(provenanceStatement()), {
      ...provenanceOptions,
      digest: `sha256:${"d".repeat(64)}`,
    }).ok,
    false,
  );

  const wrongCommit = provenanceStatement();
  wrongCommit.predicate.buildDefinition.resolvedDependencies[0].digest.gitCommit = OTHER_SHA;
  assert.equal(verifyProvenanceOutput(encode(wrongCommit), provenanceOptions).ok, false);

  const wrongWorkflow = provenanceStatement();
  wrongWorkflow.predicate.buildDefinition.externalParameters.workflow.path =
    ".github/workflows/other.yml";
  assert.equal(verifyProvenanceOutput(encode(wrongWorkflow), provenanceOptions).ok, false);

  const wrongRepo = provenanceStatement();
  wrongRepo.predicate.buildDefinition.externalParameters.workflow.repository =
    "https://github.com/Other/Repo";
  assert.equal(verifyProvenanceOutput(encode(wrongRepo), provenanceOptions).ok, false);

  const nonProvenance = provenanceStatement({ predicateType: "https://spdx.dev/Document/v2.3" });
  assert.equal(verifyProvenanceOutput(encode(nonProvenance), provenanceOptions).ok, false);
});

test("SLSA v0.2 materials with a git sha1 are verified", () => {
  const statement = {
    _type: "https://in-toto.io/Statement/v0.1",
    subject: [{ name: "ghcr.io/win-pay/wpay-api", digest: { sha256: DIGEST.slice(7) } }],
    predicateType: "https://slsa.dev/provenance/v0.2",
    predicate: {
      builder: {
        id: "https://github.com/Win-Pay/W-Pay/.github/workflows/deploy.yml@refs/heads/main",
      },
      materials: [
        {
          uri: "git+https://github.com/Win-Pay/W-Pay@refs/heads/main",
          digest: { sha1: SHA },
        },
      ],
    },
  };
  assert.equal(
    verifyProvenanceOutput(JSON.stringify(statement), provenanceOptions).ok,
    true,
  );
});

test("deploy workflow and Helm chart keep the release-integrity wiring", () => {
  const workflow = readFileSync(
    new URL("../../.github/workflows/deploy.yml", import.meta.url),
    "utf8",
  );
  const chartValues = readFileSync(
    new URL("../../helm/wpay/values.yaml", import.meta.url),
    "utf8",
  );
  const chartHelper = readFileSync(
    new URL("../../helm/wpay/templates/_helpers.tpl", import.meta.url),
    "utf8",
  );
  assert.match(workflow, /commit_sha:\s*\n\s+description:/);
  assert.doesNotMatch(workflow, /\bimage_tag:/);
  assert.match(workflow, /use_existing_images:/);
  assert.match(workflow, /break_glass_approval:/);
  assert.match(workflow, /node scripts\/deploy-preflight\.mjs/);
  assert.match(workflow, /node scripts\/check-image-tags\.mjs --mode build/);
  assert.match(workflow, /node scripts\/resolve-image-digests\.mjs/);
  assert.match(workflow, /node scripts\/verify-image-provenance\.mjs/);
  assert.match(workflow, /node scripts\/write-deploy-summary\.mjs/);
  assert.match(workflow, /actions\/attest-build-provenance@/);
  assert.match(workflow, /cosign verify-attestation/);
  assert.match(workflow, /gh attestation verify/);
  assert.match(workflow, /--values \/tmp\/image-digests\.json/);
  const pinnedCheckouts = workflow.match(/ref: \$\{\{ needs\.preflight\.outputs\.commit_sha \}\}/g) ?? [];
  assert.ok(pinnedCheckouts.length >= 5, `expected every job to pin commit_sha, found ${pinnedCheckouts.length}`);
  assert.match(chartValues, /digests: \{\}/);
  assert.match(chartHelper, /define "wpay\.image"/);
  assert.match(chartHelper, /\@%s/);
});

test("deploy summary records commit, digests, checks, verification and break-glass", () => {
  const summary = formatDeploySummary({
    environment: "production",
    commitSha: SHA,
    mode: "build and push",
    workflowRunUrl: "https://github.com/Win-Pay/W-Pay/actions/runs/9",
    checks: [
      { name: "CI", status: "success", url: "https://github.com/Win-Pay/W-Pay/actions/runs/1" },
      { name: "Security", status: "success", url: "https://github.com/Win-Pay/W-Pay/actions/runs/2" },
    ],
    digests: { api: DIGEST },
    cosign: "passed",
    migration: "success",
    helm: { release: "wpay", revision: "4", status: "success" },
    smoke: "passed",
    breakGlass: true,
    approval: "Approved by @maintainer in issue #1",
  });
  assert.match(summary, /Deploy release summary/);
  assert.match(summary, new RegExp(SHA));
  assert.match(summary, new RegExp(DIGEST));
  assert.match(summary, /Break-glass bypass: yes — approval: Approved by @maintainer/);
  assert.match(summary, /revision 4/);
  assert.match(summary, /Smoke test: passed/);
  const noBypass = formatDeploySummary({ commitSha: SHA });
  assert.match(noBypass, /Break-glass bypass: no/);
});
