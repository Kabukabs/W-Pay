#!/usr/bin/env node
// Validates release inputs and requires successful CI and Security runs for
// the exact target commit before any image build, push, migration or deploy.
import { appendFileSync } from "node:fs";
import {
  REQUIRED_WORKFLOWS,
  evaluateRequiredChecks,
  validateReleaseInputs,
} from "./lib/release-integrity.mjs";

const env = process.env;
const apiUrl = (env.GITHUB_API_URL || "https://api.github.com").replace(/\/+$/, "");
const repository = env.GITHUB_REPOSITORY || "";
const token = env.GITHUB_TOKEN || "";
const environment = env.INPUT_ENVIRONMENT || "";
const useExistingImages = env.INPUT_USE_EXISTING_IMAGES === "true";
const breakGlass = env.INPUT_BREAK_GLASS === "true";
const approvalInput = env.INPUT_BREAK_GLASS_APPROVAL || "";

function fail(message) {
  console.error(`::error::${message}`);
  process.exit(1);
}

function setOutput(key, value) {
  const line = `${key}=${String(value).replace(/\r?\n/g, " ")}\n`;
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, line);
  else process.stdout.write(line);
}

function appendSummary(markdown) {
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
}

const validation = validateReleaseInputs({
  commitSha: env.INPUT_COMMIT_SHA,
  checkedOutSha: env.GITHUB_SHA,
  useExistingImages,
  breakGlass,
  breakGlassApproval: approvalInput,
});
if (!validation.ok) fail(validation.reason);

async function fetchWorkflowRuns(commitSha) {
  const url = `${apiUrl}/repos/${repository}/actions/runs?head_sha=${encodeURIComponent(commitSha)}&per_page=100`;
  const response = await fetch(url, {
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
    },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(`could not list workflow runs: HTTP ${response.status}`);
  }
  const body = await response.json();
  return Array.isArray(body.workflow_runs) ? body.workflow_runs : [];
}

let runs = [];
let apiError = "";
try {
  runs = await fetchWorkflowRuns(validation.commitSha);
} catch (error) {
  apiError = error instanceof Error ? error.message : String(error);
  if (!validation.breakGlass) {
    fail(`${apiError}; refusing to deploy without verified CI and security results`);
  }
}

const checks = evaluateRequiredChecks({
  runs,
  commitSha: validation.commitSha,
  requiredWorkflows: REQUIRED_WORKFLOWS,
  breakGlass: validation.breakGlass,
  approval: validation.approval,
});
if (!checks.ok) fail(checks.reason);

const registryOwner = (env.GITHUB_REPOSITORY_OWNER || repository.split("/")[0] || "").toLowerCase();
if (!registryOwner) fail("could not determine the registry owner");

setOutput("commit_sha", validation.commitSha);
setOutput("registry_owner", registryOwner);
setOutput("checks_json", JSON.stringify(checks.results));
setOutput("bypassed", checks.bypassed ? "true" : "false");

const checkLines = checks.results.map(
  (check) => `- ${check.name}: ${check.status}${check.url ? ` (${check.url})` : ""}`,
);
const bypassLine = checks.bypassed
  ? `- Break-glass bypass: **yes** — approval: ${checks.approval}`
  : "- Break-glass bypass: no";
const apiLine = apiError ? `\n- GitHub API warning: ${apiError}` : "";
appendSummary(
  [
    "### Release preflight",
    "",
    `- Repository: ${repository}`,
    `- Environment: ${environment || "unknown"}`,
    `- Commit: \`${validation.commitSha}\``,
    `- Source mode: ${useExistingImages ? "existing verified images" : "build and push"}`,
    bypassLine,
    "",
    "#### Required checks",
    "",
    ...checkLines,
    apiLine,
  ]
    .join("\n")
    .trim(),
);

if (checks.bypassed) {
  console.log(`::warning::${checks.reason}; approval: ${checks.approval}`);
} else {
  console.log(`Required checks passed for ${validation.commitSha}`);
}
for (const check of checks.results) {
  console.log(`${check.name}: ${check.status}${check.url ? ` ${check.url}` : ""}`);
}
