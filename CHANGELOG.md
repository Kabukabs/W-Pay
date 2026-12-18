# Changelog

All notable changes to W-Pay are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versioning and
release records follow [docs/RELEASING.md](docs/RELEASING.md).

## [Unreleased]

No tagged releases exist yet: every workspace manifest is still at `0.1.0`, and
no version has been published. The history below is backfilled from repository
commits, migrations and dated verification records. Dates are commit dates in
UTC; commit hashes identify the implementing change. Nothing here claims a
hosted deployment, contract redeployment or audit that did not happen.

### Added

- **2026-12-18** — Source-matched Testnet redeploy and lifecycle evidence
  (#58). Rebuilt all 16 contracts with `rustc 1.100.1`/`wasm32v1-none`,
  redeployed them into `deployments/testnet-2026-12-18.json`, and verified
  built = recorded = on-chain WASM hashes 16/16 with the fail-closed verifier
  (`--record` and `--wasm-dir` options). Added
  `scripts/e2e-lifecycle-testnet.cjs` and recorded fresh Testnet evidence for
  merchant reactivation, invoice/checkout memo payments, net-cap refunds with
  partial/full/rejected statuses, escrow release/dispute/resolve, subscription
  subscribe/charge/cancel, settlement create/execute and local API memo-binding
  confirmation. The deploy script records toolchain/source commit and accepts
  `--wasm-dir`. **Required operator action:** update hosted `CONTRACT_*_ID`
  values from `deployments/testnet-2026-12-18.json` and redeploy the API to use
  the source-matched contracts; old deployment records are preserved.

- **2026-12-18** — Soroban RPC failover, OpenAPI validation, token-verified
  payment events, and timelocked treasury thresholds. Added multi-endpoint RPC
  configuration (`STELLAR_RPC_URLS`, `STELLAR_RPC_FALLBACK_URLS`) with bounded
  timeouts, retry/backoff, circuit breakers, cancellation and single-shot
  `sendTransaction` across the SDK, API and indexer; exposed aggregated RPC
  health on API/indexer health and Prometheus metrics; added generated OpenAPI
  metadata and component schemas for every API route with a deterministic
  no-database CI check (`pnpm openapi:check`); included the token in
  `PaymentRouter` payment events and made the indexer/API reject tokenless
  legacy events or token mismatches; and timelocked, bounded, cancellable
  `TreasuryVault` threshold increases while keeping decreases immediate.
  **Required operator action:** apply all pending database migrations listed in
  `docs/MIGRATIONS.md` (`0008_settlement_automation` through
  `20261218000000_settlement_terminal_and_indexer_gap`), redeploy updated
  API/indexer/SDK code, review the new `STELLAR_RPC_*` resilience settings, and
  redeploy `PaymentRouter` and `TreasuryVault` before using the new
  event/threshold flows. See
  `docs/MIGRATIONS.md`, `docs/ENVIRONMENT.md`, `docs/CONTRACTS.md` and
  `docs/INDEXER.md`.

- **Off-site backup copy.** The backup workflow can copy the encrypted dump to
  S3-compatible storage and verify it, and the disaster recovery guide covers
  point-in-time recovery and passphrase recovery. **Required operator action:**
  set `BACKUP_S3_URI` and its credentials to enable the copy.
- **Resident background worker.** `apps/api` now has a `worker` entrypoint and
  `docker-compose.prod.yml` a matching service with `/health` and `/metrics`.
  **Required operator action:** none for serverless hosts; on Compose, deploy the
  new `worker` service (the API's in-process webhook timer is now off there).
- **2026-12-04** — Payment links and a verified Stellar asset registry
  (`53c5f19`). Added the `PaymentLink` model and `POST`/`GET`/`PATCH`
  `/v1/payment-links` routes plus public lookup and atomic redemption
  (`/v1/payment-links/public/:slug`), which issues a normal invoice. Added
  `GET /v1/assets` with curated XLM/USDC metadata and unknown-token reporting,
  merchant dashboard link management, checkout asset/fee disclosure, and SDK and
  shared type updates. Tests cover link redemption and asset resolution.
  **Breaking change:** none intended, but the new routes require updated API
  code and database schema. **Required operator action:** apply migration
  `0009_payment_links` before deploying the API; no contract change is required.
- **2026-12-04** — Reproducible Testnet deployment checks (`1de479f`). Added
  `pnpm verify:testnet` (read-only verification of every recorded contract's
  on-chain WASM hash and upload/create transactions, with `--wasm-dir` to compare
  a fresh build against the deployment record), a dated
  `deployments/testnet-verification-2026-12-04.json` record, and TypeScript
  money-invariant property tests.
- **2026-12-04** — Checkout QR code and SEP-1 `stellar.toml` (`ce93ab3`). The
  checkout renders a QR code for an open invoice URL and the web app serves
  `/.well-known/stellar.toml` as `text/plain` with Testnet-only facts. Also
  added the V2 gap analysis, internal security review, incident-response plan
  and Mainnet release checklist documents.
- **2026-11-30** — Contract test snapshots and OSV dependency review
  (`55bf153`). Added additional Soroban boundary/authorization tests and
  replaced the blocked dependency-review action with an OSV lockfile diff
  workflow ([PR #6](https://github.com/Win-Pay/W-Pay/pull/6)).
- **2026-11-23** — Real Freighter checkout harness and settlement metrics
  (`9bd4e83`, `66d3fac`). Added a manual workflow and Playwright spec for a real
  browser wallet, plus Prometheus metrics, Grafana dashboard and alert rules for
  settlement/webhook/API state. The recorded checkout run is local Testnet
  evidence, not a hosted or CI run.
- **2026-11-22** — Settlement automation, indexer recovery and backup hardening
  (`2cf1076`, `89aa100`). Added bounded automatic settlement (`off`, `prepare`,
  `execute`) with atomic payment claims, refund-aware amounts, retry/backoff,
  alerts, retry/reconciliation routes, migration `0008_settlement_automation`,
  indexer checkpoint reset/bounded replay/consistency reporting, and encrypted,
  checksummed backups with a full-table restore drill. **Required operator
  action:** apply migration `0008_settlement_automation`, set any chosen
  `SETTLEMENT_*` variables and, for `execute`, supply an operator key holding
  the contract `Operator` role. The hosted API was not redeployed with this
  change.
- **2026-11-13** — Refresh-token families and durable indexer cursors
  (`cbe3928`). Added migrations `0006_refresh_tokens` and
  `0007_indexer_cursor`, hashed rotating refresh cookies with family revocation,
  logout endpoints, single-use SEP-53 wallet challenges, fail-closed frontend
  API configuration and durable indexer paging. **Required operator action:**
  apply migrations `0006` and `0007`; configure the new session/CORS/cookie
  variables in `docs/ENVIRONMENT.md`.
- **2026-11-13** — Account lockout, serverless catch-up and nonce CSP
  (`4de510e`, `eec64e1`, `4709c09`, `abb2428`). Added per-account failed-login
  lockout (`429 ACCOUNT_LOCKED`), the cron-secret protected
  `GET /v1/internal/maintenance` endpoint with Vercel/GitHub catch-up schedules,
  per-request CSP nonces, and the refund approval retry endpoint. **Required
  operator action:** set `CRON_SECRET` in both Vercel and GitHub to enable
  catch-up; the endpoint is hidden (`404`) when unset.
- **2026-11-12** — Initial W-Pay platform baseline (`0b3568c`, `70680b4`,
  `52aa2ab`, `cf66924`). Added the monorepo applications (API, indexer,
  checkout, merchant/admin dashboards, mobile PWA, extension), 16 Soroban
  contracts, TypeScript SDK and shared packages, Prisma schema and migrations
  `0001_init` through `0005_settlement_batches` (blockchain links, text event
  index, indexer failures, settlement batches), webhook signing/SSRF guard,
  Docker/Compose/Kubernetes/Helm manifests, CI/security workflows and docs. The
  16 contracts were deployed to Stellar Testnet and recorded in
  `deployments/testnet.json`.

- **2026-12-17** — Monitoring stack for Compose. Prometheus and Alertmanager can be added to
  the production stack, and CI checks the alert rules. **Required operator
  action:** provide the receiver URL in the file named by
  `ALERT_WEBHOOK_URL_FILE`; the placeholder URL is gone.

- **2026-12-17** — Dashboard images and Helm support. The release workflow builds and signs
  the merchant and admin dashboards, and the chart can deploy them. **Required
  operator action:** none unless you enable them in Helm values.

### Changed

- **Deploy smoke test.** The deploy workflow now fails on an API that is not
  ready or is missing current routes, instead of only checking `/v1/health`.
- **Maintenance workflow configuration.** The scheduled catch-up no longer has a
  hardcoded API host and no longer succeeds when unconfigured. It retries network
  and 5xx failures. **Required operator action:** set the `MAINTENANCE_API_URL`
  (or `API_PUBLIC_URL`) repository variable and the `CRON_SECRET` secret.
- **2026-12-04** — Deployment script now fails closed when an existing recorded
  contract runs a different WASM hash, instead of skipping it. Redeploying a
  changed contract requires a new `DEPLOYMENTS_FILE` record and updated
  `CONTRACT_*_ID` values; the original `deployments/testnet.json` record is
  preserved (`1de479f`). **Required operator action:** build from source and use
  a dated deployment record for contract changes; see
  [docs/RELEASING.md](docs/RELEASING.md).
- **2026-11-30** — Refund, verification, availability and frontend fixes
  (`d59913e`). Contract semantics changed: refunds are capped at merchant net
  proceeds (not gross amount), `PaymentRouter` sets `REFUNDED` only when
  cumulative refunds reach net, and `MerchantRegistry` emits `approve` on
  reactivation. The API now parses RPC `createdAt` epoch strings for ledger-time
  expiry, tightens invoice/payment/refund scoping, degrades the Redis limiter
  instead of hanging, scopes indexer duplicate detection to the event key, and
  the checkout captures the transaction hash before submission so retries only
  re-confirm. Added `NEXT_PUBLIC_CHECKOUT_URL` and `VITE_CHECKOUT_URL`.
  **Breaking change (on-chain): yes — refund cap and status semantics.**
  **Required operator action:** rebuild and redeploy/upgrade `PaymentRouter`,
  `RefundManager` and `MerchantRegistry`; the deployed Testnet WASM predates
  these fixes as recorded in
  [docs/TESTNET_VERIFICATION.md](docs/TESTNET_VERIFICATION.md).
- **2026-11-20** — Merchant scoping, settlement docs and dashboard verification
  (`9f0fd10`). Tightened merchant-scoped API access and refreshed dashboard
  tests and settlement documentation.
- **2026-11-13** — Hosted stack and frontend integration (`cbe3928`,
  `d12e60a`, `407fd22`, `d7f550f`). Wired checkout, merchant and admin apps to
  the shared session client; added Vercel serverless packaging and build
  pipeline, production Compose/Caddy stack, origin checks, stricter production
  configuration validation and webhook delivery hardening. The hosted database
  was left at the seven migrations that existed at that deployment.
- **2026-11-12** — Testnet deployment verification and confirmation hardening
  (`52aa2ab`, `cf66924`). Invoice/payment confirmation began verifying the
  contract invocation, memo, token, payer, amount and emitted event instead of
  trusting a supplied hash; added readiness probes, indexer dead letters,
  settlement batches and browser tests.

- **2026-12-17** — Deploy migration gates. Migrations are no longer applied without a recent
  successful production backup and a clean migration status. **Required operator
  action:** get `backup.yml` passing before the next production deploy.

### Fixed

- **2026-12-18** — Mobile PWA and extension clients now have component, manifest/build and Playwright smoke coverage; the extension normalizes invoice numbers in the popup, ignores whitespace-only context-menu selections, and uses an AA-contrast save button on the options page.
- **2026-12-17** — An explicit `TRUST_PROXY=0` now disables Express proxy trust in production instead of being replaced by the production default of `1`. When the variable is unset, production keeps the documented default of `1` and non-production keeps `0`; explicit positive hop counts are unchanged. **Required operator action:** none.
- **2026-12-17** — Invoice numbers now use 8 random bytes (16 uppercase hex
  characters) instead of 3, and direct invoice creation and payment-link
  redemption retry bounded times on `Invoice.number` unique conflicts instead
  of failing with a 500. Legacy 6-hex invoice numbers remain valid for validation
  and lookup.
- **2026-12-04** — Restored the missing Prisma `migration_lock.toml`, corrected
  stale migration/test/deployment counts in repository docs, and added money
  helper invariant tests (`1de479f`).
- **2026-11-30** — Fixed refund caps and status reporting, merchant
  reactivation events, ledger-time expiry parsing, authorization/scoping holes,
  indexer checkpoints advancing on unrelated conflicts, rate-limiter hangs, and
  checkout recovery UI defects (`d59913e`).
- **2026-11-23** — Normalized PostgreSQL URLs in backup/restore scripts so
  Prisma-only parameters such as `?schema=public` are stripped before
  `pg_dump`/`pg_restore`/`psql` while TLS and encoded credentials are preserved
  (`5b3e704`). Also fixed workflow validation and the audit-only cache failure
  (`945d696`).
- **2026-11-22** — Fixed the Soroban clippy gate (`575012f`).
- **2026-11-13** — Fixed API error mapping (`401`/`403`/`404`/`413`/`502` and
  body-parser failures), JWT algorithm confusion, production session/cookie
  handling, login lockout, webhook delivery edge cases and hosted cron failures
  (`370b4fd`, `753e563`, `d12e60a`, `4de510e`, `7e8caf6`, `3fafefc`).

### Security

- **2026-12-17** — Bound manual deployments to a tested commit and verified immutable image provenance. `deploy.yml` now takes `commit_sha` instead of a free-form `image_tag`, verifies matching green `ci.yml` and `security.yml` runs for that commit, refuses to overwrite existing image tags, checks out the same commit in every job, verifies cosign signatures and SLSA provenance (digest, repository, workflow and commit) with digest-based Helm deployment, and records an audit summary. Rollback/hotfix use `use_existing_images=true`; emergency CI bypass requires `break_glass=true` with `break_glass_approval`. The Helm chart supports `image.digests`. **Required operator action:** dispatch `deploy.yml` with a full `commit_sha`; use `use_existing_images=true` to deploy previously signed images; set `image.digests` for manual immutable Helm installs.
- **2026-12-17** — Hardened web and indexer pods. The Helm chart now runs them as a non-root
  user with no added privileges, adds liveness and readiness probes and reads
  their resources from values.
- **2026-12-16** — Updated `serde_json` from `1.0.154` to `1.0.157` in the
  contracts lockfile (`da4bfff`), added `CODEOWNERS` (`303b677`) and added a
  `pull_request_target` PR safety check that inspects changed files and flags
  risky automation, scripts, secrets or obfuscated content (`2990335`,
  `ec23524`).
- **2026-11-30** — Pinned GitHub Actions to commit SHAs, replaced the blocked
  dependency-review action with OSV lockfile scanning, triaged Rust advisories
  `RUSTSEC-2026-0387` and `RUSTSEC-2026-0620` with explicit CI ignores and
  documentation in [docs/AUDIT.md](docs/AUDIT.md), and hardened dependency
  update policy (`43349d1`, `ebfbb86`, `70bacfe`, `55bf153`).
- **2026-11-13** — Hardened API error mapping and pinned JWT verification
  algorithms (`370b4fd`); added per-account login lockout, per-request CSP
  nonces, strict production secrets/config validation and fail-closed webhook
  target checks (`d12e60a`, `4de510e`).
- **2026-11-12** — Added webhook SSRF protection, HMAC-signed deliveries,
  authorization tests for contract entry points and security workflows
  (`52aa2ab`, `cf66924`).

### Deprecated

- No deprecations have been announced in the unreleased history.

### Removed

- No removals have been announced in the unreleased history.
