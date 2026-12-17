#!/usr/bin/env node
// Resolves the immutable sha256 digest for every release image tagged with the
// target commit. Fails closed if any image or its digest is missing.
import { appendFileSync, writeFileSync } from "node:fs";
import { RELEASE_IMAGES, validateImageDigests } from "./lib/release-integrity.mjs";

const args = process.argv.slice(2);
function argValue(flag) {
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
}

const tag = String(argValue("--tag") || "").trim().toLowerCase();
if (!/^[0-9a-f]{40}$/.test(tag)) {
  console.error("::error::--tag must be a full 40-character commit SHA");
  process.exit(2);
}
const registry = "https://ghcr.io";
const owner = (process.env.GITHUB_REPOSITORY_OWNER || "").toLowerCase();
const actor = process.env.GITHUB_ACTOR || "";
const tokenValue = process.env.GITHUB_TOKEN || "";
if (!owner || !tokenValue) {
  console.error("::error::GITHUB_REPOSITORY_OWNER and GITHUB_TOKEN are required to resolve digests");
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

async function resolveDigest(image, tagValue) {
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
  if (!response.ok) {
    throw new Error(
      `image wpay-${image}:${tagValue} is missing or unreadable (HTTP ${response.status})`,
    );
  }
  const digest = response.headers.get("docker-content-digest");
  if (!digest) throw new Error(`GHCR returned no digest for wpay-${image}:${tagValue}`);
  return digest.trim().toLowerCase();
}

const digests = {};
try {
  for (const image of RELEASE_IMAGES) {
    digests[image] = await resolveDigest(image, tag);
  }
} catch (error) {
  console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

const checked = validateImageDigests(digests);
if (!checked.ok) {
  console.error(`::error::${checked.reason}`);
  process.exit(1);
}

const json = JSON.stringify(checked.digests);
writeFileSync("image-digests.json", `${JSON.stringify(checked.digests, null, 2)}\n`);
if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, `digests=${json}\n`);
}
console.log(json);
