#!/usr/bin/env node
// Verifies `cosign verify-attestation` output binds an immutable image digest
// to the expected repository, deploy workflow and source commit.
import { readFileSync } from "node:fs";
import { verifyProvenanceOutput } from "./lib/release-integrity.mjs";

const args = process.argv.slice(2);
function argValue(flag) {
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
}

const file = argValue("--file");
const repository = argValue("--repository");
const commit = argValue("--commit");
const digest = argValue("--digest");
const workflow = argValue("--workflow") || ".github/workflows/deploy.yml";
if (!file || !repository || !commit || !digest) {
  console.error(
    "usage: node scripts/verify-image-provenance.mjs --file <attestations> --repository <owner/repo> --commit <sha> --digest <sha256:...> [--workflow <path>]",
  );
  process.exit(2);
}

let text;
try {
  text = readFileSync(file, "utf8");
} catch (error) {
  console.error(`::error::could not read attestation output: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

const result = verifyProvenanceOutput(text, { repository, commit, digest, workflow });
if (!result.ok) {
  console.error(`::error::provenance verification failed for ${repository}@${digest}: ${result.reason}`);
  process.exit(1);
}
console.log(`provenance verified for ${repository}@${digest} at ${result.commit} (${workflow})`);
