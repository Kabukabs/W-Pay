# Versioning, releases and compatibility

This page defines how W-Pay versions its components, how a release is tagged
and recorded, who updates hosted deployment notes, and what compatibility rules
apply to API, SDK, contract and database changes.

**Current state:** there are no tagged releases, no published packages and no
Mainnet deployment. Every workspace manifest reports `0.1.0`; the SDK packages
are marked `private` and the Rust workspace has `publish = false`. Until the
first tag is created, notable changes are recorded under
`## [Unreleased]` in [CHANGELOG.md](../CHANGELOG.md). Published version numbers
below are the process to follow, not a claim that releases already exist.

## Versioning scheme

W-Pay uses [Semantic Versioning 2.0.0](https://semver.org/) for a repository
release train across the API, SDK and shared packages, contracts, migrations
and apps. One tag (`vMAJOR.MINOR.PATCH`) identifies one tested, deployable
repository state; this avoids pretending that API, SDK, contracts and frontends
have independent release histories before they are actually published.

| Component | Versioned by | Compatibility rule |
| --- | --- | --- |
| REST API | Repository release + URL prefix (`/v1`) | Additive changes within `/v1`; breaking changes need a new prefix or a documented deprecation window. |
| TypeScript SDK / shared packages | Repository release (currently `private`) | Same SemVer rules as the API; breaking signatures require a major bump (or minor while `0.y.z`). |
| Soroban contracts | Repository release + crate version + WASM SHA-256 | Contract state, event and authorization semantics are compatibility boundaries; a redeploy is required for changed WASM. |
| Database migrations | Repository release + migration name | Numbered migrations are append-only; deploy migrations before code that depends on them. |
| Apps / container images | Repository release + immutable git SHA image tag/digest (`deploy.yml` input `commit_sha`) | Images are tagged with the full commit SHA and deployed by digest; rollback redeploys a previous verified commit with `use_existing_images=true`. |

While on `0.y.z`, minor versions may contain breaking changes, but every
breaking change must still be labelled explicitly in the changelog with the
required operator action. Patch versions are fixes and documentation-only or
build-only changes that do not break callers.

## Release record

A release record ties deployable versions to the things an operator must align.
Create `docs/releases/vX.Y.Z.md` in the release PR (the directory does not exist
yet because no release has been cut) with this template:

```markdown
# W-Pay vX.Y.Z — YYYY-MM-DD

- Git tag / commit:
- API image tag / digest:
- Indexer image tag / digest:
- Web / merchant / admin image tags / digests:
- Database migration high-water mark (e.g. `0009_payment_links`):
- Contract deployment record(s) (file under `deployments/`) and changed WASM SHA-256s:
- Environment variable additions/removals:
- Breaking changes and required operator actions:
- Hosted deployment notes updated (date, verified endpoints, applied migrations):
```

The matching `CHANGELOG.md` section is the human-readable source of truth for
what changed; the release record is the deployment checklist and the evidence
that versions, migrations, contract records and image tags belong together.
Never rewrite an existing deployment record under `deployments/`; add a new
dated record instead.

## Tag and release process

Only a maintainer with repository write access performs the release steps.
There is no automated publish/release workflow in the repository today.

1. Confirm `main` is green (or record any known pre-existing failures in the
   release record) and that no required migration or contract action is missing.
2. Open a release preparation PR:
   - rename `## [Unreleased]` in `CHANGELOG.md` to
     `## [X.Y.Z] - YYYY-MM-DD` and add a fresh empty `## [Unreleased]` above it;
   - update version fields in the root/workspace `package.json` files and
     `packages/contracts/Cargo.toml` (`[workspace.package] version`) to `X.Y.Z`;
   - add `docs/releases/vX.Y.Z.md` using the template above;
   - run `pnpm docs:links`, `pnpm typecheck`, `pnpm lint`, `pnpm test`,
     `pnpm contracts:test` (when Rust is available) and the contract build
     checks listed in [CONTRIBUTING.md](../CONTRIBUTING.md);
   - update hosted deployment notes only if a deployment was actually verified
     (see below).
3. Merge the release PR, then tag the merge commit:

   ```bash
   git tag -a vX.Y.Z -m "W-Pay vX.Y.Z"
   git push upstream vX.Y.Z
   ```

4. Publish GitHub Release notes copied from the changelog section. Editing the
   GitHub Release text is allowed; do not edit past changelog entries to match
   a later state. If a package or SDK is published later, do it from the tagged
   commit and record the registry version in the release record.

If a release must be withdrawn, add a `### Changed` or `### Security` note in
the next release and update the release record; do not delete the tag or
rewrite historical changelog entries silently.

## Release deployment integrity

Releases from `.github/workflows/deploy.yml` are bound to a full 40-character
commit SHA and immutable image digests:

- Build mode requires the input `commit_sha` to equal the dispatched commit.
  All jobs (build, migrate, deploy) check out that same SHA.
- The target commit must have successful `ci.yml` and `security.yml` runs.
  Missing, pending or failed runs block the deploy. The only bypass is an
explicit `break_glass=true` with a documented `break_glass_approval`, which is
recorded in the run summary.
- Images are pushed with the commit SHA as tag, refused if the tag already
exists, signed keylessly, and attested with build provenance. Before migration
or deploy, signatures and SLSA provenance are verified for every digest and
must bind the digest to this repository, `deploy.yml` and `commit_sha`.
- Helm deploys `image.digests` (`@sha256:...`), not a mutable tag. The deploy
summary and `deploy-summary.json` artifact record commit, checks, digests,
cosign result, migration result, Helm revision and any break-glass approval.

Rollback and hotfix use the same workflow: dispatch with `commit_sha` of the
previous verified release and `use_existing_images=true` (rollback), or merge a
fix, wait for green CI/security on its commit and build normally (hotfix). See
[DEPLOYMENT.md](DEPLOYMENT.md#6-rollback-and-hotfix).

## Who updates hosted deployment notes

The **release manager** (the maintainer performing the deployment, or the
PR author when they have verified the hosted state) updates the repository
deployment notes in the same change that records the deployment. Specifically:

- [README.md](../README.md) — deployment status block, migration counts and
  verified hosted facts;
- [DEPLOYMENTS.md](../DEPLOYMENTS.md) — hosted components, Neon migration
  count, contract deployment records and verification dates;
- [docs/VERCEL.md](VERCEL.md) — Vercel project state, applied migrations and
  known stale builds;
- [docs/API.md](API.md) — hosted API note when deployed routes lag the repository;
- [docs/DEPLOYMENT_VERIFICATION.md](DEPLOYMENT_VERIFICATION.md) — dated read-only
  or post-deployment verification record.

Each update must state the date, what was checked (commands or endpoints and
outcomes), the git SHA/image tag or migration count observed, and what remains
pending. Do not describe the hosted stack as current based only on a green CI
run or a merged PR; require the endpoint/migration check that proves it. If the
deployment is blocked on credentials or owner action, update the notes to say
so instead of leaving an older status.

## Migration compatibility policy

- Keep `packages/database/prisma/migrations/` append-only. Never edit or
  renumber a migration after it has been recorded in `_prisma_migrations`.
- Prefer additive changes with defaults and nullable columns so old code can
  still run during rollout. Defensive expand/contract (add new column/table,
  backfill and switch code, drop in a later release) is required before
  destructive changes; never combine a drop/rename with the first deploy that
  depends on it.
- A schema change PR must include the generated migration and evidence that it
  applies to a fresh database and to a populated database with existing data
  (or a documented test), plus `prisma migrate diff` showing no drift.
- Rollout order is: take a verified backup/snapshot → `pnpm db:migrate`
  (deploying migrations) → deploy the API/image that needs the new schema →
  smoke-check health and affected routes. The deploy workflow runs migrations
  before Helm upgrade; for the hosted Vercel/Neon stack the owner runs
  `pnpm db:migrate` against the unpooled URL before redeploying the API.
- Roll back code first: additive migrations are designed so the previous API
  can run against the migrated schema. Restore from backup only when a
  destructive change cannot be rolled back in code.
- Every migration added since the last release must be listed in the release
  record (or the changelog entry with an explicit operator action). If the
  hosted database is behind, say so in the hosted deployment notes.

## Contract compatibility policy

- Contract storage layout, events, authorization, fee/refund semantics and
  error behavior are compatibility boundaries. Changing them requires a written
  upgrade note in the PR explaining storage impact, event/indexer impact and
  rollback/upgrade path, as required by
  [CONTRIBUTING.md](../CONTRIBUTING.md#contract-changes).
- A changed contract is not deployed just because source merged. Build with
  `pnpm contracts:build`, record the new WASM SHA-256, and deploy or upgrade
  with a **new dated deployment record** (for example
  `DEPLOYMENTS_FILE=deployments/testnet-YYYY-MM-DD.json`). Preserve previous
  records and do not overwrite `deployments/testnet.json`; update
  `CONTRACT_*_ID` environment variables in the same release when a new contract
  id is created.
- Prove deployment integrity with `pnpm verify:testnet` and, when build
  artifacts are available, `node scripts/verify-testnet-deployments.cjs
  --wasm-dir <release-dir>` so deployed WASM matches both the record and the
  reviewed source. The deploy script fails closed when an existing contract
  runs a different WASM hash.
- A changed contract that has not been rebuilt/redeployed must be called out in
  the changelog and hosted notes as pending owner action; never reuse old
  verification evidence for new source. Event-schema changes also require an
  indexer update and replay plan before deployment.
- There is no Mainnet deployment; the Mainnet release checklist and independent
  audit gates in [docs/MAINNET_RELEASE_CHECKLIST.md](MAINNET_RELEASE_CHECKLIST.md)
  still apply.

## Changelog and PR guidance

- Add a `CHANGELOG.md` entry under `## [Unreleased]` for any user-visible or
  operator-visible change: API/SDK behavior, contract semantics, migrations,
  environment variables, security fixes, deployment tooling, or notable
  feature work.
- Use the Keep a Changelog headings: `Added`, `Changed`, `Fixed`, `Security`,
  `Deprecated`, `Removed`. Start each backfilled/historical entry with the date
  and commit/PR reference where known; do not invent versions or release dates.
- Label breaking changes explicitly and list required operator actions
  (migration name, contract build/redeploy/upgrade, new environment variables,
  rollout order).
- Documentation-only, test-only, CI-only or trivial formatting changes do not
  need a changelog entry; state why in the PR. The PR template checklist asks
  for an entry or an explanation, and `pnpm docs:links` checks local links in
  the changelog and docs in CI. The check is intentionally non-blocking for
  deciding whether a trivial change deserves an entry.
