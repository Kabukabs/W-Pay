#!/usr/bin/env node
// Writes the audit-friendly deploy summary as markdown (job summary) and JSON
// (uploaded artifact) with commit, digests, checks, verification and Helm revision.
import { appendFileSync, writeFileSync } from "node:fs";
import { formatDeploySummary } from "./lib/release-integrity.mjs";

const env = process.env;

function parseJson(value, fallback) {
  if (!value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

const checks = parseJson(env.SUMMARY_CHECKS_JSON, []);
const digests = parseJson(env.SUMMARY_DIGESTS_JSON, {});
const serverUrl = env.GITHUB_SERVER_URL || "https://github.com";
const workflowRunUrl =
  env.GITHUB_REPOSITORY && env.GITHUB_RUN_ID
    ? `${serverUrl}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
    : "";

const data = {
  repository: env.GITHUB_REPOSITORY || "",
  environment: env.SUMMARY_ENVIRONMENT || "",
  commitSha: env.SUMMARY_COMMIT_SHA || "",
  mode:
    env.SUMMARY_MODE === "existing"
      ? "existing verified images"
      : "build and push from commit_sha",
  workflowRunUrl,
  checks,
  digests,
  cosign: env.SUMMARY_COSIGN_RESULT || "not run",
  migration: env.SUMMARY_MIGRATION_RESULT || "not run",
  helm: {
    release: "wpay",
    revision: env.SUMMARY_HELM_REVISION || "not recorded",
    status: env.SUMMARY_HELM_RESULT || "not run",
  },
  smoke: env.SUMMARY_SMOKE_RESULT || "not run",
  breakGlass: env.SUMMARY_BREAK_GLASS === "true",
  approval: env.SUMMARY_BREAK_GLASS_APPROVAL || "",
  recordedAt: new Date().toISOString(),
};

const markdown = formatDeploySummary(data);
writeFileSync("deploy-summary.json", `${JSON.stringify(data, null, 2)}\n`);
if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
console.log(markdown);
