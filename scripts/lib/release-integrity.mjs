// Release-integrity decisions for the manual deploy workflow. Every check fails
// closed: missing, malformed or mismatched evidence stops the deploy.

export const RELEASE_IMAGES = ["api", "indexer", "web", "merchant-dashboard", "admin-dashboard"];

export const REQUIRED_WORKFLOWS = [
  { name: "CI", path: ".github/workflows/ci.yml" },
  { name: "Security", path: ".github/workflows/security.yml" },
];

const FULL_SHA = /^[0-9a-f]{40}$/i;
const DIGEST = /^sha256:[0-9a-f]{64}$/i;
const WORKFLOW_PATH = /^\.[A-Za-z0-9_./-]+\.ya?ml$/;

export function isFullCommitSha(value) {
  return typeof value === "string" && FULL_SHA.test(value.trim());
}

export function isImageDigest(value) {
  return typeof value === "string" && DIGEST.test(value.trim());
}

/**
 * Validates workflow inputs before any build, push, migration or deploy runs.
 * A build must be dispatched from the exact commit it builds; existing-image
 * rollback/hotfix may target an older commit but still needs a full SHA and
 * verified provenance later.
 */
export function validateReleaseInputs({
  commitSha,
  checkedOutSha,
  useExistingImages = false,
  breakGlass = false,
  breakGlassApproval = "",
}) {
  const errors = [];
  const sha = typeof commitSha === "string" ? commitSha.trim().toLowerCase() : "";
  if (!isFullCommitSha(sha)) {
    errors.push("commit_sha must be a full 40-character hexadecimal Git commit SHA");
  }
  if (!useExistingImages) {
    const checkedOut = typeof checkedOutSha === "string" ? checkedOutSha.trim().toLowerCase() : "";
    if (!isFullCommitSha(checkedOut)) {
      errors.push("the workflow checked-out commit is not a full commit SHA");
    } else if (sha && sha !== checkedOut) {
      errors.push(
        `commit_sha ${sha} does not match the checked-out workflow commit ${checkedOut}; dispatch the workflow from that commit or set use_existing_images`,
      );
    }
  }
  const approval = typeof breakGlassApproval === "string" ? breakGlassApproval.trim().replace(/\s+/g, " ") : "";
  if (breakGlass && approval.length < 10) {
    errors.push(
      "break_glass requires break_glass_approval naming the approving maintainer and reference (at least 10 characters)",
    );
  }
  return errors.length
    ? { ok: false, reason: errors.join("; "), errors }
    : {
        ok: true,
        commitSha: sha,
        useExistingImages: Boolean(useExistingImages),
        breakGlass: Boolean(breakGlass),
        approval,
      };
}

function matchesWorkflow(run, workflow) {
  const path = typeof run?.path === "string" ? run.path.toLowerCase() : "";
  if (path) return path === workflow.path.toLowerCase();
  const name = String(run?.name ?? run?.workflow_name ?? "").toLowerCase();
  return name === workflow.name.toLowerCase();
}

/**
 * Requires a completed, successful run of every required workflow for the
 * exact target commit. Break-glass proceeds only with an explicit approval and
 * is reported as a bypass so the caller can record it in the deploy summary.
 */
export function evaluateRequiredChecks({
  runs,
  commitSha,
  requiredWorkflows = REQUIRED_WORKFLOWS,
  breakGlass = false,
  approval = "",
}) {
  const sha = typeof commitSha === "string" ? commitSha.trim().toLowerCase() : "";
  const allRuns = Array.isArray(runs) ? runs : [];
  const results = [];
  const failures = [];

  for (const workflow of requiredWorkflows) {
    const matching = allRuns.filter(
      (run) =>
        typeof run?.head_sha === "string" &&
        run.head_sha.toLowerCase() === sha &&
        matchesWorkflow(run, workflow),
    );
    const success = matching.find((run) => run.status === "completed" && run.conclusion === "success");
    if (success) {
      results.push({
        name: workflow.name,
        workflow: workflow.path,
        status: "success",
        url: success.html_url ?? null,
      });
      continue;
    }
    const pending = matching.find((run) => run.status !== "completed");
    if (pending) {
      results.push({
        name: workflow.name,
        workflow: workflow.path,
        status: "pending",
        url: pending.html_url ?? null,
      });
      failures.push(`${workflow.name} is still ${pending.status ?? "pending"} for ${sha}`);
      continue;
    }
    if (matching.length > 0) {
      const latest = matching[0];
      results.push({
        name: workflow.name,
        workflow: workflow.path,
        status: "failed",
        conclusion: latest.conclusion ?? "unknown",
        url: latest.html_url ?? null,
      });
      failures.push(
        `${workflow.name} did not succeed for ${sha} (${latest.conclusion ?? "unknown"})`,
      );
      continue;
    }
    results.push({
      name: workflow.name,
      workflow: workflow.path,
      status: "missing",
      url: null,
    });
    failures.push(`no ${workflow.name} run was found for ${sha}`);
  }

  if (failures.length === 0) {
    return { ok: true, bypassed: false, results, failures: [] };
  }
  const cleanApproval = typeof approval === "string" ? approval.trim() : "";
  if (breakGlass) {
    if (cleanApproval.length < 10) {
      return {
        ok: false,
        bypassed: false,
        results,
        failures: [...failures, "break-glass approval is missing or too short"],
      };
    }
    return {
      ok: true,
      bypassed: true,
      approval: cleanApproval.replace(/\s+/g, " "),
      results,
      failures,
      reason: `required checks bypassed under break-glass approval: ${failures.join("; ")}`,
    };
  }
  return {
    ok: false,
    bypassed: false,
    results,
    failures,
    reason: `required checks did not pass: ${failures.join("; ")}`,
  };
}

/** Build refuses existing tags; existing-image deploys require all images. */
export function evaluateImagePresence({
  mode,
  present,
  images = RELEASE_IMAGES,
}) {
  const presentSet = new Set(Array.isArray(present) ? present : []);
  if (mode === "build") {
    const collisions = images.filter((image) => presentSet.has(image));
    if (collisions.length > 0) {
      return {
        ok: false,
        reason: `image tag already exists for: ${collisions.join(", ")}. Refusing to overwrite signed tags; use use_existing_images for a verified rollback or remove the existing tag deliberately.`,
      };
    }
    return { ok: true, reason: "no existing image tags" };
  }
  if (mode === "existing") {
    const missing = images.filter((image) => !presentSet.has(image));
    if (missing.length > 0) {
      return { ok: false, reason: `missing existing images for: ${missing.join(", ")}` };
    }
    return { ok: true, reason: "all image tags exist" };
  }
  return { ok: false, reason: `unknown image presence mode: ${mode}` };
}

export function validateImageDigests(digests, images = RELEASE_IMAGES) {
  if (!digests || typeof digests !== "object" || Array.isArray(digests)) {
    return { ok: false, reason: "image digests must be an object keyed by image name" };
  }
  const normalized = {};
  const errors = [];
  for (const image of images) {
    const value = typeof digests[image] === "string" ? digests[image].trim().toLowerCase() : "";
    if (!isImageDigest(value)) {
      errors.push(`${image} digest must be sha256:<64 hex characters>`);
    } else {
      normalized[image] = value;
    }
  }
  return errors.length > 0
    ? { ok: false, reason: errors.join("; ") }
    : { ok: true, digests: normalized };
}

function decodeJsonPayload(text) {
  const value = Buffer.from(String(text), "base64").toString("utf8");
  return JSON.parse(value);
}

/**
 * Parses `cosign verify-attestation` stdout. Accepts DSSE envelopes with a
 * base64 payload, bare in-toto statements and JSON arrays.
 */
export function parseAttestationOutput(text) {
  if (typeof text !== "string" || text.trim() === "") return [];
  const candidates = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      candidates.push(JSON.parse(trimmed));
    } catch {
      // Ignore non-JSON log lines; the whole-text parse below handles pretty JSON.
    }
  }
  if (candidates.length === 0) {
    try {
      candidates.push(JSON.parse(text));
    } catch {
      return [];
    }
  }
  const flat = candidates.flatMap((candidate) => (Array.isArray(candidate) ? candidate : [candidate]));
  const statements = [];
  for (const item of flat) {
    let payload = item?.payload ?? item?.dsseEnvelope?.payload ?? item?.envelope?.payload;
    if (typeof payload === "string") {
      try {
        payload = decodeJsonPayload(payload);
      } catch {
        continue;
      }
    } else if (payload && typeof payload === "object") {
      payload = payload;
    } else {
      payload = item;
    }
    if (payload && typeof payload === "object" && Array.isArray(payload.subject) && payload.predicate) {
      statements.push(payload);
    }
  }
  return statements;
}

function normalizeRepository(repository) {
  const raw = String(repository ?? "").trim().toLowerCase();
  const slug = raw
    .replace(/^https?:\/\//, "")
    .replace(/^github\.com\//, "")
    .replace(/\.git$/, "")
    .replace(/\/+$/, "");
  if (/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/.test(slug)) {
    return { slug, url: `https://github.com/${slug}` };
  }
  return null;
}

function normalizeDigest(digest) {
  return String(digest ?? "").trim().toLowerCase();
}

function digestHex(digest) {
  return normalizeDigest(digest).replace(/^sha256:/, "");
}

function subjectMatchesDigest(statement, digest) {
  const expected = digestHex(digest);
  const subjects = Array.isArray(statement?.subject) ? statement.subject : [];
  return subjects.some((subject) => {
    const value = subject?.digest?.sha256 ?? subject?.digest?.SHA256;
    return typeof value === "string" && value.toLowerCase() === expected;
  });
}

function isProvenanceStatement(statement) {
  const type = String(statement?.predicateType ?? "");
  return type.includes("slsa.dev/provenance/v1") || type.includes("slsa.dev/provenance/v0.2");
}

function extractProvenanceFields(statement) {
  const predicate = statement?.predicate ?? {};
  const external = predicate.buildDefinition?.externalParameters ?? {};
  const workflow = external.workflow;
  const builderId = String(predicate.runDetails?.builder?.id ?? predicate.builder?.id ?? "");
  const commits = [];
  const repoCommitUris = [];

  // SLSA v1 resolvedDependencies and SLSA v0.2 materials both record source
  // control materials with a git commit digest.
  for (const dependency of [
    ...(predicate.buildDefinition?.resolvedDependencies ?? []),
    ...(predicate.materials ?? []),
  ]) {
    const d = dependency?.digest ?? {};
    const uri = String(dependency?.uri ?? "");
    if (typeof d.gitCommit === "string") {
      commits.push(d.gitCommit.toLowerCase());
      repoCommitUris.push(uri.toLowerCase());
    } else if (typeof d.sha1 === "string" && /git\+|github\.com/i.test(uri)) {
      commits.push(d.sha1.toLowerCase());
      repoCommitUris.push(uri.toLowerCase());
    }
  }
  const envSha = predicate.invocation?.environment?.github_sha1;
  if (typeof envSha === "string" && envSha.length > 0) commits.push(envSha.toLowerCase());

  return { predicate, external, workflow, builderId, commits, repoCommitUris };
}

/** Verifies one SLSA provenance statement binds the image digest to commit/repo/workflow. */
export function verifyProvenanceStatement(
  statement,
  { repository, commit, digest, workflow = ".github/workflows/deploy.yml" },
) {
  const repo = normalizeRepository(repository);
  if (!repo) return { ok: false, reason: `invalid repository: ${repository}` };
  const expectedCommit = String(commit ?? "").trim().toLowerCase();
  if (!isFullCommitSha(expectedCommit)) {
    return { ok: false, reason: "expected commit must be a full 40-character Git SHA" };
  }
  if (!isImageDigest(digest)) return { ok: false, reason: "expected digest is malformed" };
  if (!WORKFLOW_PATH.test(workflow)) return { ok: false, reason: "workflow path is malformed" };
  if (!isProvenanceStatement(statement)) {
    return { ok: false, reason: "attestation is not SLSA provenance (v0.2 or v1)" };
  }
  if (!subjectMatchesDigest(statement, digest)) {
    return { ok: false, reason: "attestation subject does not match the expected image digest" };
  }

  const { external, workflow: workflowMeta, builderId, commits, repoCommitUris } =
    extractProvenanceFields(statement);
  const expectedWorkflow = workflow.toLowerCase();
  const expectedBuilderPrefix = `${repo.slug}/${expectedWorkflow}@`;

  // Prefer the SLSA v1 workflow metadata. Fall back to the builder id only
  // when it is the GitHub Actions workflow identity for this repository.
  let workflowBound = false;
  if (workflowMeta && typeof workflowMeta === "object") {
    const wfRepo = normalizeRepository(workflowMeta.repository ?? external.repository);
    const wfPath = String(workflowMeta.path ?? workflowMeta.workflow_path ?? "").toLowerCase();
    workflowBound = Boolean(wfRepo && wfRepo.slug === repo.slug && wfPath === expectedWorkflow);
  } else if (typeof external.repository === "string" && typeof external.path === "string") {
    const wfRepo = normalizeRepository(external.repository);
    workflowBound = Boolean(
      wfRepo &&
        wfRepo.slug === repo.slug &&
        external.path.toLowerCase() === expectedWorkflow,
    );
  } else {
    workflowBound = builderId.toLowerCase().includes(expectedBuilderPrefix);
  }
  if (!workflowBound) {
    return {
      ok: false,
      reason: `provenance workflow identity does not match ${repo.slug}/${workflow}`,
    };
  }

  if (commits.length === 0) {
    return { ok: false, reason: "provenance records no source commit" };
  }
  if (!commits.includes(expectedCommit)) {
    return {
      ok: false,
      reason: `provenance source commit ${commits.join(", ")} does not match expected ${expectedCommit}`,
    };
  }
  // Any dependency that names this repository must resolve to the expected commit.
  const mismatched = repoCommitUris.findIndex(
    (uri, index) => uri.includes(repo.slug) && commits[index] !== expectedCommit,
  );
  if (mismatched !== -1) {
    return {
      ok: false,
      reason: `provenance repository ${repoCommitUris[mismatched]} resolved to ${commits[mismatched]}, not ${expectedCommit}`,
    };
  }
  return { ok: true, reason: "provenance binds digest, repository, workflow and commit", commit: expectedCommit };
}

/** Verifies `cosign verify-attestation` text for one immutable image digest. */
export function verifyProvenanceOutput(text, options) {
  const statements = parseAttestationOutput(text);
  if (statements.length === 0) {
    return { ok: false, reason: "no verifiable attestations were found in the cosign output" };
  }
  const candidates = statements.filter(
    (statement) => isProvenanceStatement(statement) && subjectMatchesDigest(statement, options.digest),
  );
  if (candidates.length === 0) {
    return {
      ok: false,
      reason: "no SLSA provenance attestation matches the expected image digest",
    };
  }
  const results = candidates.map((statement) => verifyProvenanceStatement(statement, options));
  const passed = results.find((result) => result.ok);
  if (passed) return passed;
  return { ok: false, reason: results.map((result) => result.reason).join("; ") };
}

function safeText(value) {
  return String(value ?? "")
    .replace(/\r?\n/g, " ")
    .replace(/\|/g, "\\|")
    .trim();
}

/** Human- and machine-readable deploy record for audit and rollback. */
export function formatDeploySummary(data = {}) {
  const checks = Array.isArray(data.checks) ? data.checks : [];
  const digests = data.digests && typeof data.digests === "object" ? data.digests : {};
  const breakGlass = Boolean(data.breakGlass);
  const approval = safeText(data.approval);
  const lines = [
    "## Deploy release summary",
    "",
    `- Environment: ${safeText(data.environment || "unknown")}`,
    `- Commit: \`${safeText(data.commitSha || "unknown")}\``,
    `- Source mode: ${safeText(data.mode || "unknown")}`,
    `- Workflow run: ${safeText(data.workflowRunUrl || "not recorded")}`,
    `- Break-glass bypass: ${breakGlass ? `yes — approval: ${approval || "missing"}` : "no"}`,
    "",
    "### Required checks",
    "",
  ];
  if (checks.length === 0) {
    lines.push("- No check results were recorded.");
  } else {
    lines.push("| Workflow | Status | Run |", "| --- | --- | --- |");
    for (const check of checks) {
      lines.push(
        `| ${safeText(check.name || check.workflow)} | ${safeText(check.status)} | ${safeText(check.url || "—")} |`,
      );
    }
  }
  lines.push("", "### Image digests", "");
  if (Object.keys(digests).length === 0) {
    lines.push("- No image digests were recorded.");
  } else {
    lines.push("| Image | Digest |", "| --- | --- |");
    for (const [name, digest] of Object.entries(digests)) {
      lines.push(`| ${safeText(name)} | \`${safeText(digest)}\` |`);
    }
  }
  lines.push(
    "",
    "### Deployment results",
    "",
    `- Cosign signature and provenance verification: ${safeText(data.cosign || "not run")}`,
    `- Database migrations: ${safeText(data.migration || "not run")}`,
    `- Helm release: ${safeText(data.helm?.release || "wpay")} revision ${safeText(data.helm?.revision || "not recorded")} (${safeText(data.helm?.status || "not run")})`,
    `- Smoke test: ${safeText(data.smoke || "not run")}`,
    "",
  );
  return lines.join("\n");
}
