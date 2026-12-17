#!/usr/bin/env node
// Checks GHCR for the commit-tagged release images. Build mode refuses to
// overwrite existing tags; existing-image mode requires every tag to be present.
import { evaluateImagePresence, RELEASE_IMAGES } from "./lib/release-integrity.mjs";

const args = process.argv.slice(2);
function argValue(flag) {
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
}

const mode = argValue("--mode");
const tag = String(argValue("--tag") || "").trim().toLowerCase();
if (!mode || !tag) {
  console.error("usage: node scripts/check-image-tags.mjs --mode build|existing --tag <commit-sha>");
  process.exit(2);
}
if (!/^[0-9a-f]{40}$/.test(tag)) {
  console.error("::error::--tag must be a full 40-character commit SHA");
  process.exit(1);
}

const registry = "https://ghcr.io";
const owner = (process.env.GITHUB_REPOSITORY_OWNER || "").toLowerCase();
const actor = process.env.GITHUB_ACTOR || "";
const tokenValue = process.env.GITHUB_TOKEN || "";
if (!owner || !tokenValue) {
  console.error("::error::GITHUB_REPOSITORY_OWNER and GITHUB_TOKEN are required to query GHCR");
  process.exit(1);
}

async function pullToken(image) {
  const scope = `repository:${owner}/wpay-${image}:pull`;
  const authorization = `Basic ${Buffer.from(`${actor || owner}:${tokenValue}`).toString("base64")}`;
  const response = await fetch(`${registry}/token?service=ghcr.io&scope=${encodeURIComponent(scope)}`, {
    headers: { authorization },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    throw new Error(`could not get a GHCR token for wpay-${image}: HTTP ${response.status}`);
  }
  const body = await response.json();
  if (!body?.token) throw new Error(`GHCR returned no token for wpay-${image}`);
  return body.token;
}

async function manifestExists(image, tagValue) {
  const pull = await pullToken(image);
  const response = await fetch(`${registry}/v2/${owner}/wpay-${image}/manifests/${tagValue}`, {
    method: "HEAD",
    headers: {
      authorization: `Bearer ${pull}`,
      accept:
        "application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json",
    },
    signal: AbortSignal.timeout(20_000),
  });
  if (response.status === 200) return true;
  if (response.status === 404) return false;
  throw new Error(`unexpected GHCR response for wpay-${image}:${tagValue}: HTTP ${response.status}`);
}

const present = [];
try {
  for (const image of RELEASE_IMAGES) {
    if (await manifestExists(image, tag)) present.push(image);
  }
} catch (error) {
  console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

const result = evaluateImagePresence({ mode, present });
if (!result.ok) {
  console.error(`::error::${result.reason}`);
  process.exit(1);
}
console.log(result.reason);
