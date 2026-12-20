# Testing

## Contract tests

```bash
pnpm contracts:test
```

165 tests across 18 test binaries run on the Soroban test host: 163 behaviour
tests plus two `WPAY_BENCH` resource tests (payment creation and a 20-entry
settlement execution). They cover access control, pause behaviour, state
transitions, fee math, overflow, nested auth, unknown records, boundary
amounts/lengths, per-token volume isolation and cross-contract calls. The
PaymentRouter, RefundManager and MerchantRegistry suites include regression
cases for unauthorized admin setters, refund decisions from a rotated settlement
wallet, duplicate/terminal transitions, fee/name/memo limits and non-positive
refund requests.
Snapshot files under `test_snapshots/` record ledger/auth intersections for key
scenarios.

Run the benchmarks and show their output with:

```bash
cargo test --manifest-path packages/contracts/Cargo.toml -- --nocapture \
  payment_resource_usage settlement_resource_usage
```

Randomized invariant tests cover the fee split (`fee + net == amount`, the 10%
cap, monotonic rates and i128 boundaries). They use a seeded generator, so a
failure prints the seed. Run them, or replay one seed, with:

```bash
cargo test --manifest-path packages/contracts/Cargo.toml -p wpay-fee-manager prop_test
WPAY_PROP_SEED=7 cargo test --manifest-path packages/contracts/Cargo.toml -p wpay-fee-manager prop_test
```

Known pitfall: `mock_all_auths()` does not satisfy nested auth when a
non-root contract authorizes the outer call. Refund tests therefore authorize
with the merchant settlement address explicitly.

Integration tests (`packages/contracts/integration-tests`) run as part of the
same `cargo test` invocation. `packages/contracts/event-fixtures` generates the
checked-in Soroban event snapshots consumed by the indexer decoder tests:

```bash
pnpm contracts:fixtures        # regenerate apps/indexer/fixtures/contract-events.json
pnpm contracts:fixtures:check  # verify checked-in fixtures match contract emits
```

The fixture test fails when the contracts emit a different topic/value layout;
the indexer fixture tests fail when the decoder or projection expectations no
longer match the generated events.

## TypeScript tests

```bash
pnpm test
```

744 tests pass and 2 are skipped, across fifteen packages (measured
2026-12-18 with Postgres and the JWT test secret):

| Package | Tests | Focus |
| --- | --- | --- |
| `@wpay/api` | 390 | Access rules, API keys, cookie/CSRF session refresh with rotation and reuse revocation, production config fail-closed checks, validation, error envelope, rate-limit stores, webhook signature/retry/DLQ and concurrent claim, URL guard, settlement batches, memo-bound payment/invoice verification, merchant fee/ownership enforcement, settlement executor open/add/close/execute, resume, budget and mismatch paths, automatic settlement claiming/backoff/reconciliation, indexer replay/consistency endpoints, tokenized supply intent preconditions, per-token analytics/treasury breakdowns, plus real-Postgres integration flows for payments, refunds, subscriptions, settlements, indexer operations and webhooks |
| `@wpay/indexer` | 71 | Contract-generated event-fixture decoding and drift coverage, event decoding, projections for every domain, terminal-state protection on replay, duplicate-event scoping, replay resume semantics, `jsonSafe`, token hashing, checkpoints, durable/expired cursors, dead-letter retry/recovery, bounded historical replay, consistency invariants |
| `@wpay/sdk` | 49 | HTTP client (credentials included, CSRF header, no refresh token in body, GET query never sent as a body), automatic refresh retry, call builders (including settlement windows), typed transactions/treasury/settlements/admin methods with API-error paths, Soroban gateway, wallet signers |
| `@wpay/config` | 69 | Environment validation, asset registry configuration, money conversion and fee splitting |
| `@wpay/hooks` | 15 | Freighter network passphrase/name matching and refusal to sign on a mismatched network, asset hooks |
| `@wpay/shared` | 10 | Cursor encoding, webhook HMAC/verification, wallet messages, error mapping |
| `@wpay/types` | 15 | i128 amount/address/hash boundaries, pagination, auth, merchant, payment, invoice, link, escrow, refund, subscription and webhook schemas |
| `@wpay/ui` | 5 | Tabs roving-tabindex keyboard behavior and shared UI primitives/helpers |
| `@wpay/database` | 9 (+15 migration tests) | Cursor paging, bigint serialization, notifications; dedicated forward-migration suite via `pnpm test:migrations` |
| `@wpay/admin-dashboard` | 5 | Permission helpers |
| `@wpay/merchant-dashboard` | 14 | Checkout URL helpers and notifications inbox behavior |
| `@wpay/web` | 15 | Checkout recovery, dashboard URL helpers, Stellar TOML resolution |
| `@wpay/mobile` | 29 | App lookup flows and loading/error/empty states, deep links, clipboard copy/fallback, API/checkout configuration, PWA manifest/icons and no-service-worker behavior |
| `@wpay/extension` | 38 | Invoice display, popup lookup/copy/error flows, options page, permissions and settings, background context menu, MV3 manifest and build output |
| `@wpay/e2e` | 10 (+2 skipped) | Env-name mapping vs `.env.example`, fee/amount parity, call construction, wallet message, webhook tamper tests; live-API tests skip unless `WPAY_E2E_API_URL` is set |

Without `DATABASE_URL`, the Postgres-backed files report as skipped rather than
failing. To execute them all:

```bash
DATABASE_URL=postgresql://wpay:wpay@localhost:5432/wpay?schema=public \
JWT_SECRET=test-secret-that-is-long-enough-for-validation \
RATE_LIMIT_PER_MINUTE=100000 \
pnpm test
```

Integration tests create their own users, merchants and invoices and clean up
afterwards. They require a reachable Postgres and run real transactions and
rollbacks.

Leave `REDIS_URL` unset unless a live Redis is reachable. A configured but
unreachable Redis is handled correctly in production (the rate limiter degrades
to in-process counters), but `/health` then reports `degraded` and readiness
returns 503 by design, so the health assertion that expects `ok` only passes
when the dependency is actually up.

### Forward-migration regression tests

```bash
pnpm test:migrations
```

The suite in `packages/database/src/migrations.integration.test.ts` applies every
Prisma migration to a freshly populated database and verifies that existing
rows, relationships, defaults, indexes, and constraints survive:

1. `0001_init` is applied to a new scratch database and representative rows are
   seeded into all 18 baseline tables.
2. `0002_blockchain_links` through `0009_payment_links` are copied and deployed
   one at a time with `prisma migrate deploy` through a temporary migrations
   directory. After each step the test compares a stored baseline snapshot and
   checks the migration's new columns, defaults, indexes, foreign keys, unique
   constraints, nullability, and cascade/set-null behavior. This covers
   contract links, text event indexes, dead-letter rows, settlement batches and
   automation columns, refresh-token families, indexer cursors, and payment
   links.
3. `prisma migrate diff --from-migrations ... --to-schema-datamodel ... --exit-code`
   must report no schema drift, and a deliberately modified model must make the
   same command fail.
4. Negative tests alter a seeded `Payment` amount and delete a seeded
   `Notification`, proving the preservation check fails and names the changed
   table. Failures are prefixed with `[<migration>] <assertion> failed` so the
   broken migration and invariant are immediately visible.

The runner uses no production credentials. When
`MIGRATION_TEST_DATABASE_URL` is set it uses that disposable server; otherwise it
reuses `DATABASE_URL` only when its host is localhost (as in CI), or starts a
temporary `postgres:16-alpine` Docker container on a random loopback port and
removes it when finished. The test creates and drops its own
`wpay_mig_*`/`wpay_mig_shadow_*` databases per run, so it requires a role with
`CREATEDB`. The CI `javascript` job runs `pnpm test:migrations` after Prisma
generate/migrate with a 10-minute step timeout.

#### Adding a migration

1. Add `packages/database/prisma/migrations/<number>_<name>/migration.sql`.
2. Add the directory name to `MIGRATIONS` in
   `packages/database/src/migrations.integration.test.ts`. `beforeAll` fails
   with an explicit reminder when a migration directory is missing from that
   list.
3. Add an `it(...)` stage that calls `applyMigration(stage)` and asserts the
   new behavior with the existing helpers: `assertBaselinePreserved`,
   `assertColumn`, `assertIndexes`, `assertForeignKey`, and `expectRejected`.
   Seed or update temp rows inside the stage for new tables/columns; keep
   0001 seed rows covering every pre-existing entity and adjust
   `BASELINE_TABLES` only if a baseline column changes as part of an
   intentional migration.
4. Run `pnpm test:migrations` locally before opening the PR. The drift check
   also fails if `schema.prisma` and migrations disagree.

#### Operator validation on a populated backup copy

Before applying a migration to production, restore the latest verified backup
(or a sanitized snapshot) into an isolated scratch Postgres instance and
validate the same forward path there:

1. Record baseline counts and money invariants on the restored copy before
   migrating (for example `SELECT COUNT(*), COALESCE(SUM("amount"), 0) FROM
   "Payment"` and equivalent checks for `Invoice`, `Refund`, `Escrow`,
   `SettlementWindow`, and `SettlementEntry`).
2. Run `pnpm test:migrations` first to prove the repository's full migration
   chain and schema drift check pass on a clean database.
3. Apply migrations to the restored copy with
   `DATABASE_URL='postgresql://...' pnpm db:migrate`, then re-run the same
   counts/sums and confirm existing rows are unchanged, new columns have their
   documented defaults, and `_prisma_migrations` lists the expected applied
   migrations. Re-run `pnpm db:migrate` once to confirm it is idempotent.
4. Exercise the application's read-only health/consistency checks against the
   migrated copy, then discard the scratch instance. Never use the production
   connection string for this validation and take a fresh backup immediately
   before applying the migration to production.

### Coverage

Vitest coverage is configured for every package with a test suite. The shared
preset lives in `vitest.coverage.ts` (source include/exclude patterns, v8
provider, `text`/`json-summary`/`json`/`lcov`/`html` reporters, and report
generation even when tests fail); each package has a `vitest.config.ts` with its
own source include globs and measured thresholds.

Run the suite inventory and full coverage locally with a reachable Postgres so
the API/indexer integration files run:

```bash
pnpm test:suites

DATABASE_URL=postgresql://wpay:wpay@localhost:5432/wpay?schema=public \
JWT_SECRET=test-secret-that-is-long-enough-for-validation \
RATE_LIMIT_PER_MINUTE=100000 \
pnpm test:coverage
```

Reports are written to each package's `coverage/` directory. The API package can
also be run alone with `pnpm --filter @wpay/api test:coverage`. Without
`DATABASE_URL`, Postgres-backed API/indexer tests skip and the API/indexer
thresholds intentionally fail because the measured baseline assumes those tests
ran.

#### Baseline and thresholds

Baselines were measured on 2026-12-18 with Postgres and the integration suites
enabled. Thresholds are integer floors at or just below the measured values;
`statements` and `lines` match because v8 treats top-level statements as lines.

| Package | Statements | Branches | Functions | Lines | Enforced floor (stmts / branch / funcs / lines) |
| --- | ---: | ---: | ---: | ---: | --- |
| `@wpay/api` | 91.56% | 80.93% | 91.06% | 91.56% | 91 / 80 / 91 / 91 |
| `@wpay/indexer` | 91.57% | 79.27% | 91.48% | 91.57% | 91 / 79 / 91 / 91 |
| `@wpay/sdk` | 73.30% | 79.08% | 54.31% | 73.30% | 73 / 78 / 53 / 73 |
| `@wpay/config` | 92.04% | 84.03% | 78.94% | 92.04% | 92 / 84 / 78 / 92 |
| `@wpay/database` | 97.40% | 84.09% | 100% | 97.40% | 97 / 84 / 100 / 97 |
| `@wpay/shared` | 80.98% | 89.65% | 55.55% | 80.98% | 80 / 89 / 55 / 80 |
| `@wpay/types` | 100% | 100% | 100% | 100% | 100 / 100 / 100 / 100 |
| `@wpay/ui` | 69.88% | 66.00% | 88.46% | 69.88% | 69 / 66 / 88 / 69 |
| `@wpay/hooks` | 23.47% | 73.19% | 57.89% | 23.47% | 23 / 73 / 57 / 23 |
| `@wpay/extension` | 98.15% | 84.46% | 100% | 98.15% | 98 / 84 / 100 / 98 |
| `@wpay/mobile` | 94.28% | 90.98% | 94.11% | 94.28% | 94 / 90 / 94 / 94 |
| `@wpay/web` | 33.09% | 77.65% | 61.90% | 33.09% | 33 / 77 / 61 / 33 |
| `@wpay/admin-dashboard` | 2.87% | 44.00% | 40.00% | 2.87% | 2 / 44 / 40 / 2 |
| `@wpay/merchant-dashboard` | 4.77% | 54.76% | 31.81% | 4.77% | 4 / 54 / 31 / 4 |
| `@wpay/e2e` | — | — | — | — | No production source; tests run under coverage with a zero-file report |

The API config also sets per-file floors for critical payment, auth, fee,
webhook, rate-limit and settlement code: `src/config.ts`,
`src/audit.service.ts`, `src/rate-limit.store.ts`,
`src/settlement-executor.ts`, `src/modules/auth.ts`,
`src/modules/payments.ts`, `src/modules/payment-links.ts`,
`src/modules/invoices.ts`, `src/modules/merchants.ts`,
`src/modules/operations.ts`, `src/modules/platform.ts`,
`src/webhooks/url-guard.ts` and `src/webhooks/webhooks.service.ts`. Changes to
these paths must not lower their file-level coverage.

**Ratchet policy:** thresholds are floors and must not be lowered to make a PR
pass. When coverage improves (or new tests cover a gap), raise the affected
threshold in the same PR and update the baseline table above. New
payment/auth/security code must include tests in the same PR and meet or exceed
the existing file floor; CI runs `pnpm test:coverage`, appends the summary to the
job summary, uploads `coverage-report` artifacts (HTML/LCOV/JSON), and fails the
job when any global or per-file threshold regresses.

#### Empty suites and suite inventory

`pnpm test:suites` scans every workspace package with a `test` script and fails
if it uses `--passWithNoTests`, has no `test:coverage` script, or contains zero
test files. CI runs this before coverage so a package cannot pass green with no
tests. Neither `@wpay/mobile` nor `@wpay/extension` uses `--passWithNoTests`;
their suites fail if test files disappear. `@wpay/types` and `@wpay/ui` also
have populated suites; `@wpay/e2e` contains only cross-package tests and lists
its zero production source files explicitly.

### Mobile PWA and extension tests

Run the two client suites and their production builds locally with:

```bash
pnpm --filter @wpay/mobile test
pnpm --filter @wpay/mobile test:coverage
pnpm --filter @wpay/mobile build
pnpm --filter @wpay/extension test
pnpm --filter @wpay/extension test:coverage
pnpm --filter @wpay/extension build
```

- **`@wpay/mobile`** uses `happy-dom` and Testing Library for the `App`
  component: empty state, validation, loading, API errors and recovery, deep
  links, clipboard copy plus `execCommand` fallback/failure, and API/checkout
  configuration errors or loopback fallbacks. A separate manifest test checks
  `manifest.webmanifest` fields, every declared icon file and PNG dimensions,
  the `index.html` manifest/icon links, and asserts that no service worker is
  registered (the README documents that offline caching is intentionally off
  so stale invoice data is never served).
- **`@wpay/extension`** tests the popup and options pages in `happy-dom` with
  mocked `chrome.storage`, `chrome.permissions`, clipboard and `fetch`, plus the
  background context-menu and popup handoff. Manifest tests check MV3 entry
  points, icon dimensions, exact `permissions`, optional per-origin host scopes,
  that `docs/EXTENSION.md` documents every permission, and that `scripts/build.mjs`
  produces a `dist/` containing the manifest, pages, scripts and icons without
  missing references.

Both suites run under `pnpm test` and `pnpm test:coverage` in the `javascript`
CI job, and `pnpm test:suites` guards against empty suites.

### Playwright browser flow

```bash
pnpm exec playwright install --with-deps chromium firefox webkit
pnpm test:browser
```

The Chromium suite runs in six projects against production builds created once
by `tests/playwright/prepare.mjs`. The mobile PWA is served from `vite preview`
(built with `VITE_API_URL` and `VITE_CHECKOUT_URL` set by the Playwright config)
and the extension is served from its built `apps/extension/dist` directory.

- **checkout** (12): the customer app with a mocked Freighter provider and mocked
  API routes, covering missing wallet handling, merchant/fee disclosure, QR
  sharing, asset decimals/warnings, connect/sign/submit/confirm, failed and
  ambiguous submissions, reload recovery, polling, payment-link redemption and
  the separate landing page.
- **merchant** (4): sign-in, merchant status/fee/registry and API-backed
  analytics, paginated lists with retry and tab reset, and notification reads.
- **admin** (6): sign-in, health/indexer failure counts, operator-role refusal,
  every operator section at a narrow viewport, operator controls and staff
  notification reads.
- **mobile** (5): runs in a 360×800 mobile viewport against the production PWA
  preview. Covers invoice lookup and clipboard copy, `execCommand` fallback when
  the async clipboard rejects, lookup error recovery, the served manifest/icon
  metadata, the absence of a service-worker registration, and malformed
  `?invoice=` deep links without an API call. It also runs axe checks on the
  shell, invoice result and validation error and asserts 44px touch targets.
- **extension** (5): serves the built MV3 `dist` with mocked `chrome.storage`,
  `chrome.permissions`, clipboard and API routes. Covers popup settings load,
  lookup loading/result/copy feedback, exact-origin host permission request and
  denial, origin validation and saving, 404/500 and clipboard failure states,
  the options page, the built manifest/pages/scripts/icons, and axe checks on
  the popup and options pages.
- **a11y** (5): axe checks (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, failing
  on serious/critical with no allowlist) plus keyboard-only and touch-target
  tests for checkout, the merchant and admin dashboards (all tabs), the mobile
  PWA and the extension popup. See [ACCESSIBILITY.md](ACCESSIBILITY.md) for the
  covered states, contrast audit and manual screen-reader checklist.

Run only the client smoke projects with:

```bash
pnpm exec playwright test --project=mobile --project=extension
```

Measured 2026-12-18 locally: 37 passed (1.4 min, Playwright 1.65 with
Chromium). The CI `browser` job runs the full suite. These tests exercise the
UI, manifest and wallet adapter contract with mocked APIs; they do not load the
real Freighter extension or submit to Testnet. Real screen-reader
(VoiceOver/NVDA) smoke tests are still manual and have not been run in this
environment.

### Full-stack browser E2E

The mocked specs above stay fast and unchanged. A separate deterministic suite
exercises the real local stack end to end:

```bash
# Postgres and Redis must be reachable with the default URLs
# postgresql://wpay:wpay@localhost:5432/wpay and redis://localhost:6379.
pnpm install
pnpm db:generate
pnpm --filter @wpay/database migrate
pnpm exec playwright install --with-deps chromium
pnpm test:browser:fullstack
```

`playwright.fullstack.config.ts` starts five local processes with no external
network access or Testnet funds:

- **stub RPC** (`tests/fullstack/stub-rpc.cjs`) on `127.0.0.1:4200`: implements
  the Soroban JSON-RPC methods used by the API (accounts, simulation,
  submission, transaction status, ledger headers and contract events) and
  synthesises a `payment` event only for a signed `create_payment` invocation
  targeting the deterministic payment router ID.
- **API** on `localhost:4100`: built from `apps/api` and pointed at the stub,
  with migrations already applied, `NODE_ENV=test`, Redis rate limiting enabled
  with a high test quota, and the webhook worker disabled.
- **web** (`3100`), **merchant dashboard** (`3101`) and **admin dashboard**
  (`3102`): Next dev servers built from the workspace packages once by
  `tests/fullstack/prepare.mjs`.

Each test installs a mocked `window.freighter` whose `signTransaction` signs
real XDR envelopes with a deterministic test keypair and whose `signMessage`
signs wallet challenges. Six single-worker tests cover:

1. Wallet sign-in and merchant onboarding (`PENDING`, no registry id) with
   persisted user, merchant and audit assertions.
2. Email login for a seeded active merchant, invoice creation and payment link
   creation through the dashboard, with Prisma and audit assertions.
3. Public checkout invoice lookup, fee breakdown, QR code, wallet connect,
   sign/submit/confirm against the stub RPC and profile receipt, asserting the
   settled payment row, paid invoice, audit entry and public invoice API.
4. Public payment link preview and redemption into a new linked invoice,
   including the incremented redemption count.
5. Operator login, health/indexer views, approving a pending merchant and
   resolving an indexer failure, with API and audit assertions.
6. Validation and authorization errors: unknown invoice, paused link,
   non-operator API 403 and admin denial, and rejected merchant sign-in.

Test data is cleaned before and after every test (including audit rows,
wallet nonces and indexer fixtures) and the Prisma client is closed in
`afterAll`. Traces on failure go to `test-results/`; service logs go to
`.logs/`. CI runs the same suite in the bounded `browser-fullstack` job
(25-minute job timeout, 18-minute test step) and uploads traces and logs on
failure. Local run measured 2026-12-16: **6 passed (1.4 min)** with Playwright
1.65 and Chromium.

## Soroban resource measurements

Local metering uses the test host's cost estimate, so the numbers are
reproducible without network access:

```bash
cargo test --manifest-path packages/contracts/Cargo.toml -- --nocapture \
  payment_resource_usage settlement_resource_usage
```

Measured 2026-11-12:

| Operation | CPU instructions | Memory bytes | Read entries / bytes | Write entries / bytes | Event bytes | Resource fee (stroops) |
| --- | --- | --- | --- | --- | --- | --- |
| `payment.create` | 38,015 | 7,538 | 0 / 0 | 0 / 0 | 0 | 27 |
| `settlement.execute` (20 entries) | 4,200,606 | 753,222 | 1 / 92 | 24 / 7,420 | 4,872 | 24,780,075 (incl. 24,647,887 rent) |

The test-host fee is a local estimate; it is not the network charge. Note the
rent component of the 20-entry settlement: a 50-entry batch exceeded the test
host's budget in `auth.rs`, which is why both the API and
`SettlementManager.MAX_ENTRIES` cap batches at 20 entries.

Real Testnet numbers, including transaction size and network simulation:

```bash
pnpm measure:testnet
```

The script reads `deployments/testnet.json` and `deployments/testnet-e2e.json`,
verifies the recorded payment over RPC/Horizon, then simulates a fresh
`create_payment` with the public payer account. It loads no secret, signs
nothing and submits nothing. Measured 2026-11-12:

| Measurement | Value |
| --- | --- |
| Recorded payment fee charged | 82,589 stroops |
| Recorded payment envelope / result / meta | 1,896 / 64 / 8,036 bytes |
| Simulated `create_payment` CPU | 2,419,372 instructions |
| Simulated disk read / write | 372 / 1,532 bytes |
| Simulated minimum resource fee | 83,770 stroops |
| Unsigned / assembled envelope | 308 / 1,840 bytes |
| Assembled transaction fee field | 83,870 stroops |

The fee difference between the recorded transaction and the simulation reflects
different ledger state (footprint and auth entries), not a fixed price. Re-run
the script to refresh the values.

## Testnet end-to-end

```bash
node scripts/deploy-testnet.cjs    # idempotent; verifies/creates the 16 contracts
node scripts/e2e-testnet.cjs       # idempotent; settles payment 1 or verifies it
```

The E2E script deploys a Stellar Asset Contract, creates trustlines through
Horizon, mints test tokens, initializes FeeManager/MerchantRegistry/PaymentRouter,
registers and approves a merchant, and submits `create_payment`. It asserts
transaction `SUCCESS`, `get_payment` status `Settled`, exact treasury/merchant
balances, and the `payment` event contents. Results are recorded in
`deployments/testnet-e2e.json`; re-running verifies the recorded payment instead
of creating a second one.

The isolated invoice suite is separate from the 16-contract record:

```bash
DEPLOYMENTS_FILE=deployments/testnet-invoice-deployments.json \
SECRET_FILE=.env.testnet-invoice.local \
CONTRACTS=feeManager,merchantRegistry,paymentRouter,invoiceManager,settlementManager \
node scripts/deploy-testnet.cjs

NODE_PATH=packages/sdk/node_modules node scripts/e2e-invoice-testnet.cjs
```

It deploys five contracts, creates a test SAC, registers and approves a
merchant, creates invoice `2`, pays it, and verifies the `invoice`, `payment`
and `paid` events plus exactly equal balance deltas. It then exercises two
settlement windows, an underfunded simulation rejection and a duplicate
execution rejection. Results are in
`deployments/testnet-invoice-e2e.json`. Negative cases and their limitations are
listed in [TESTNET_VERIFICATION.md](TESTNET_VERIFICATION.md#negative-tests-2026-11-22).

The same events were replayed into a scratch Postgres database and processed by
the real API indexer and settlement worker in `execute` mode. That run created
and executed automation window `4` with four `SUCCESS` Soroban transactions,
resolved four expected dead letters through the operator endpoint, and a stable
second pass inserted nothing and created no duplicate. The record is
`deployments/testnet-invoice-automation.json`. This was a supervised local API
process against Testnet, not the hosted Vercel deployment.

This is Testnet only. It is not a mainnet test and does not constitute an audit.
The payment was signed by generated keypairs through the SDK, not by the real
Freighter extension.

## Load and performance tests

The load suite is self-contained: it uses the local stub Soroban RPC, a local
webhook sink and seeded fixtures. It never needs production secrets, Testnet
funds or an external network. The harness covers:

| Area | File | What it exercises |
| --- | --- | --- |
| Public reads | `loadtest/wpay.k6.js` (`reads`) | `/v1/health`, public invoice lookup by number, public payment-link lookup by slug |
| Authenticated reads | `loadtest/wpay.k6.js` (`merchant_reads`) | Merchant invoice list, payment list, analytics overview |
| Writes | `loadtest/wpay.k6.js` (`writes`) | Create invoice and payment link with unique idempotency keys |
| Payment-intent concurrency | `loadtest/wpay.k6.js` (`payment_intents`) | Concurrent create/pay/cancel flows across seeded invoices, including conflict responses |
| Login bursts | `loadtest/wpay.k6.js` (`logins`) | Login requests through bcrypt, isolated in its own scenario |
| Submit/confirm | `loadtest/wpay.k6.js` (`submit_confirm`) | Stub-RPC transaction build/submit and public invoice confirm |
| Webhook delivery drain | `loadtest/wpay.k6.js` (`webhook_confirm`, `webhook_drain`) | Payment confirm enqueues `payment.settled`; polls deliveries and sink until all signed deliveries arrive and none are pending |
| Rate limiting | `loadtest/rate-limit.k6.js` | Dedicated low-quota API instance: allows the quota, returns 429 `RATE_LIMITED` with a valid `Retry-After` and `code`/`message`, leaves another client unaffected, and recovers in the next window |
| Settlement prepare/execute | `loadtest/settlement-bench.cjs` | Batch create, link, prepare intents and execute-intent against the stub RPC with deterministic payees, asserting errors, p95 budgets and minimum throughput |

### Local start and run commands

Start Postgres and Redis, generate/migrate Prisma, build the API, then run the
local helpers. All values below are loopback/test-only.

```bash
export DATABASE_URL="postgresql://wpay:wpay@localhost:5432/wpay?schema=public"
export JWT_SECRET="test-secret-that-is-long-enough-for-validation"
export NODE_PATH=apps/api/node_modules
pnpm db:generate
pnpm --filter @wpay/database migrate
pnpm --filter @wpay/api... build
mkdir -p /tmp/wpay-loadtest

node loadtest/stub-rpc.cjs > /tmp/wpay-loadtest/stub.log 2>&1 &
node loadtest/webhook-sink.cjs > /tmp/wpay-loadtest/sink.log 2>&1 &

export STELLAR_NETWORK=testnet
export STELLAR_RPC_URL=http://127.0.0.1:4200
export CONTRACT_PAYMENT_ROUTER_ID=CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526
export CONTRACT_MERCHANT_REGISTRY_ID=CABAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAFNSZ
export CONTRACT_SETTLEMENT_MANAGER_ID=CATDFOPDMINMEINZ5KKYYMFPPC5LUEWF7VZGOG6L2A47E7LK4FOCR24T
export REDIS_URL=redis://127.0.0.1:6379
export WEBHOOK_ALLOW_PRIVATE_TARGETS=1
export LOGIN_MAX_ATTEMPTS=1000
export RATE_LIMIT_PER_MINUTE=100000
export API_PORT=4000
node apps/api/dist/main.js > /tmp/wpay-loadtest/api.log 2>&1 &

API_PORT=4001 RATE_LIMIT_PER_MINUTE=4 RATE_LIMIT_WINDOW_MS=4000 \
  TRUST_PROXY=1 WEBHOOK_WORKER=off \
  node apps/api/dist/main.js > /tmp/wpay-loadtest/api-rate.log 2>&1 &

for url in http://127.0.0.1:4200/health http://127.0.0.1:4300/health \
  http://127.0.0.1:4000/v1/health http://127.0.0.1:4001/v1/health; do
  curl -sf "$url" >/dev/null
done
```

Seed fixtures and capture the generated connection data:

```bash
node loadtest/seed.cjs > /tmp/wpay-loadtest/seed.env
set -a
. /tmp/wpay-loadtest/seed.env
set +a
```

`seed.cjs` resets the stub RPC and webhook sink, creates two users (merchant and
admin), one active merchant with a registry ID, an invoice, a payment link,
40 intent invoices and a webhook endpoint; it prints `K6_*` variables. The
endpoint is inserted directly because the API intentionally rejects private
webhook URLs even when delivery to them is enabled for this local test. The
merchant and webhook endpoint are identified by the `K6_RUN` prefix, and
`cleanup.cjs` removes every seeded and scenario-created row for that run
(audit logs, refunds, deliveries, endpoints, invoices, payments, links,
settlement entries/windows, tokens, notifications, API keys and idempotency
keys).

Run the smoke profile (about 35 seconds), rate-limit contract and settlement
benchmark:

```bash
k6 run --out json=/tmp/wpay-loadtest/k6-results.json \
  -e SUMMARY_OUT=/tmp/wpay-loadtest/k6-summary.json \
  loadtest/wpay.k6.js

k6 run -e BASE_URL=http://127.0.0.1:4001 \
  -e RATE_LIMIT_REQUESTS=4 -e RATE_LIMIT_WINDOW_MS=4000 \
  -e SUMMARY_OUT=/tmp/wpay-loadtest/rate-limit-summary.json \
  loadtest/rate-limit.k6.js

node loadtest/settlement-bench.cjs

export K6_RUN
node loadtest/cleanup.cjs
```

The k6 scripts accept explicit `-e` values or the seeded `K6_*` environment.
The benchmark reads `K6_API_URL`, `K6_TOKEN` and `K6_ADMIN_TOKEN` (or logs in
with `K6_ADMIN_EMAIL`/`K6_ADMIN_PASSWORD`) and writes its JSON report to
`BENCH_OUTPUT` (default `/tmp/wpay-settlement-bench.json`). It flips the
fixture settlement window to `CLOSED` directly through Prisma before calling
`execute-intent`, because no public API transition exists for that test step,
and removes its windows, entries and audit rows in `finally` unless
`BENCH_CLEANUP=0`.

### Scenarios and thresholds

Global thresholds are `http_req_failed < 0.01`, `checks > 0.99`,
`login_failures < 0.01`, `flow_failures < 0.01`, and `webhook_drained == 1`.
The p95 budgets below are tied to service-level objectives: interactive reads
stay under 1 second, analytics under 1.2 seconds, writes under 1.5 seconds,
payment-intent flows under 2 seconds, login under 3 seconds, and submit/confirm
calls under 2–3 seconds. They include headroom for a shared 2-vCPU CI runner so
small runner noise does not flake, while a real regression still fails the job.

| k6 request name | p95 budget (ms) |
| --- | --- |
| `health`, `invoice_lookup`, `link_lookup`, `merchant_list`, `invoice_list`, `payment_list` | 1000 |
| `analytics_overview` | 1200 |
| `create_invoice`, `create_link` | 1500 |
| `payment_intent` | 2000 |
| `login` | 3000 |
| `stub_prepare` | 1000 |
| `tx_submit`, `payment_create` | 2000 |
| `invoice_confirm`, `payment_confirm` | 3000 |
| `webhook_drained` | rate must equal 1 |

Profiles are selected with `PROFILE=smoke|soak|stress` (default `smoke`):

- **smoke** — bounded CI gate: 35 seconds, 10 read VUs and 5 merchant-read
  VUs, 1 write/s, 30 concurrent intents, login bursts peaking at 3/s, 12
  submit/confirm iterations, 8 webhook payments and a 45-second drain poll.
- **soak** — sustained load for staging: `SOAK_DURATION` (default `10m`) with
  30-second ramps, 20 read and 10 merchant VUs, 2 writes/s, 5 intents/s, login
  bursts peaking at 3/s, and continuous submit/webhook traffic. Run locally
  with `PROFILE=soak SOAK_DURATION=10m k6 run loadtest/wpay.k6.js`, or
  manually via the `Load soak` workflow
  (`.github/workflows/loadtest-soak.yml`, `workflow_dispatch` with `profile`
  and optional `duration`).
- **stress** — higher arrival rates for `STRESS_DURATION` (default `2m`) to
  find limits, available from the same profile switch and workflow.

`.github/workflows/ci.yml` runs only the bounded smoke profile, the isolated
rate-limit scenario (4-second limit window in a second API process on port
4001) and the settlement benchmark; it uploads the k6 JSON output, summaries,
benchmark report and logs as artifacts. Soak and stress are intentionally
manual.

### Latest local baseline

Recorded on 2026-12-16 from commit
`a974a4f0ea966d33e75095a131ecf35dbcd049a9` on Linux x64 (2 vCPU, 7.8 GiB),
Node v24.22.2, pnpm 12.16.1, PostgreSQL 16.16, Redis 7.4.12 and k6 v2.4.0,
with the stub RPC, webhook sink, API and Postgres/Redis all on loopback. These
are local workstation numbers, not a staging soak.

| Run | Result |
| --- | --- |
| Smoke (`PROFILE=smoke`) | Passed all thresholds; 35.4s, 3,048 HTTP requests (86.0 req/s), 990 iterations, 4,994/4,994 checks, no failed requests; `webhook_drained` = 1 |
| Smoke p95 latency | health 387.5 ms; invoice lookup 317.0 ms; link lookup 285.2 ms; merchant list 311.0 ms; invoice list 317.7 ms; payment list 217.6 ms; analytics 373.0 ms; create invoice 397.8 ms; create link 435.6 ms; payment intent 139.3 ms; login 560.7 ms; stub prepare 29.3 ms; tx submit 101.6 ms; invoice confirm 159.8 ms; payment create 149.9 ms; payment confirm 108.3 ms |
| Rate-limit contract | Passed all thresholds; 4.6s, 8 requests, 14/14 checks (4 allowed, 2 throttled with 429 + `RATE_LIMITED` + valid `Retry-After`, another client allowed, recovery request allowed) |
| Settlement benchmark | Passed all thresholds; 20 iterations × 5 entries at concurrency 4 completed with 0 errors in 885.8 ms (22.58 iterations/s); p95 batch create 85.7 ms, link 38.8 ms, prepare intents 98.7 ms, execute 25.0 ms, iteration 283.8 ms |
| Cleanup | Removed 2 users, 1 merchant, 84 invoices, 50 payments, 32 links and 1 endpoint; a repeat cleanup is a no-op and fresh reseeds succeed |

### Limitations

- The stub RPC accepts transactions and returns synthetic success; it does not
  validate signatures or expose real fee, footprint or network latency. The
  settlement benchmark therefore measures API, database and intent-assembly
  cost, not on-chain confirmation. Real Testnet transaction and indexer
  coverage is described under [Testnet end-to-end](#testnet-end-to-end).
- The webhook sink answers `200` immediately, so these runs measure queue
  drain, signing and delivery fan-out, not retry/backoff or dead-letter
  behavior (those are covered by unit/integration tests).
- The rate-limit test uses a low-quota API instance, `TRUST_PROXY=1` and
  distinct `X-Forwarded-For` client addresses; it verifies the contract in
  isolation, not a production-scale flood or multi-replica Redis contention.
- Browser, extension and mobile rendering performance are outside this suite,
  and no production secrets or Testnet funds are used.
- A crashed run can leave `load-<run>` fixtures behind; rerun
  `loadtest/cleanup.cjs` with that `K6_RUN` to remove them.

## Backup and restore drill

```bash
POSTGRES_PASSWORD=... pnpm db:backup
POSTGRES_PASSWORD=... pnpm db:restore-drill
```

`scripts/db-restore-drill.sh` validates the `.sha256` sidecar (or
`EXPECTED_SHA256`), checks the archive TOC when `pg_restore` is installed (and
warns when only the Docker fallback is available), creates a scratch database,
restores the dump, compares row counts for every public table dynamically and
compares the applied `_prisma_migrations` set, then always drops the scratch
database. A clean local run on 2026-11-22 against the stable test database
restored all 21 public tables plus `_prisma_migrations`, matched all eight
applied migrations, and passed after AES-256 passphrase decryption. The backup
ciphertext SHA-256 was `c30370a3726d98d260fb91a1125a3e2197256383ccd59b9b2a4928c8f9ce5eda`.
The local run still skipped TOC validation because `pg_restore` is not installed;
the workflow verify job performs it.
`.github/workflows/backup.yml` runs a daily production dump, fails preflight
unless `DATABASE_URL` and `BACKUP_GPG_PASSPHRASE` are configured as `production`
environment secrets, restores the encrypted dump into an ephemeral Postgres and
compares every row count and the exact applied migration set with the manifests
captured at dump time; its verify job runs `pg_restore --list`. The
`restore-drill` job is independent of production and exercises the scripts
against a migrated/seeded database. A `notify-failure` job opens or updates one
`Scheduled database backup failed` issue with job results and the required
secret names, never their values. For manual copies, `BACKUP_GPG_RECIPIENT`
(public-key) or `BACKUP_GPG_PASSPHRASE` (symmetric AES-256) is supported;
`scripts/db-backup.sh` writes `<dump>.gpg`, deletes the plaintext and writes a
ciphertext `.sha256`. The drill decrypts either form. Encrypted round-trip and
retention pruning were verified locally on 2026-11-22.
The production backup/verify jobs have not run because `DATABASE_URL` and
`BACKUP_GPG_PASSPHRASE` are absent from the production environment. The last
scheduled run (`45008774752`, commit `9f0fd10`) failed at preflight with
`DATABASE_URL secret is not configured`. The independent `restore-drill` job
runs against an ephemeral Postgres, but the hardened workflow (mandatory
encryption, migration-set comparison, failure issue) has not run on GitHub yet.
A local drill is not a production backup.

## Build and type checks

```bash
pnpm typecheck
pnpm build
pnpm lint
```

`pnpm build` builds API, indexer, the three Next apps, the mobile PWA and the
extension. `@stellar/stellar-sdk` is pinned to 16.4.1 across the workspace.

Environment for all commands:

```bash
export DATABASE_URL="postgresql://wpay:wpay@localhost:5432/wpay?schema=public"
export JWT_SECRET="test-secret-that-is-long-enough-for-validation"
export REDIS_URL="redis://localhost:6379"   # optional; falls back to in-memory
```

## Manual smoke test with Testnet contracts

1. Start Postgres and Redis, run migrations and seed.
2. Export the `CONTRACT_*_ID` values from `deployments/testnet.json`.
3. `pnpm dev`.
4. `GET /v1/health` → `database: "up"`, `soroban: "up"`, contract flags.
5. Create a merchant and invoice, look it up in checkout, pay it on Testnet, then
   `POST /v1/invoices/public/:number/confirm` with the transaction hash.
6. The invoice becomes `PAID` and the payment `SETTLED` only after the API
   verifies the on-chain transaction. A bogus hash or mismatched amount returns
   `400` and leaves the invoice `OPEN`.

## Docker and infrastructure checks

```bash
JWT_SECRET=... docker compose config --quiet
docker build -f infra/docker/api.Dockerfile -t wpay-api:ci .
helm lint helm/wpay && helm template wpay helm/wpay >/dev/null
kubeconform -strict -summary k8s/*.yaml
```

Base images are pinned by digest in Dockerfiles, compose and CI. The deploy
workflow adds provenance/SBOM attestations and signs images with cosign
keyless OIDC, then verifies signatures before Helm upgrade.

## What is not tested

- Mainnet execution, real funds, or any external audit.
- The real Freighter extension in a browser. The Playwright suite mocks the
  provider; the adapter and signing helpers are unit tested. The Testnet invoice
  run used generated keypairs through the SDK. Real-extension signing is covered
  only by the opt-in `pnpm test:e2e:freighter` Chromium run, not CI.
- Real iOS Safari, Android Chrome or Firefox Android devices. The Playwright
  matrix approximates mobile engines with pinned 360×800 profiles; physical
  devices, native wallet apps, PWA install/offline behavior and pixel snapshots
  are not part of CI.
- Real-wallet Testnet submission from the browser (the API-side Testnet E2E runs
  are recorded in `deployments/testnet-e2e.json` and
  `deployments/testnet-invoice-e2e.json`, but neither loads Freighter).
- The hosted deployment running migration `0008` and the settlement-automation
  routes: `GET /v1/admin/settlements/automation` returned `404` when checked on
  2026-11-22. The automation Testnet run used a local API process.
- A production backup: the local encrypted restore drill passes, but the
  scheduled workflow fails closed for missing production secrets.
- Cluster deployment, live Prometheus scraping/alert delivery, Argo sync, image
  signing and the deploy workflow, which require infrastructure credentials.
- Long-running incident drills and chaos scenarios; backup/restore and encrypted
  backup round-trips are automated, but failover RTO/RPO is not measured.

The latest recorded remote green run is code commit `55bf153` (2026-11-30):
CI run 46420410204 and Security run 46420410164 succeeded, including the Soroban
`clippy -D warnings` gate, 157 Rust tests, both resource benchmarks, the WASM
build, TypeScript workspace, browser wallet flow, indexer/API container builds,
k6 load test, CodeQL, Trivy, Gitleaks and the dependency audit. All push checks
completed and none was skipped. Dependency review is PR-only: the pinned
OSV-Scanner workflow ran on PR
[#6](https://github.com/Win-Pay/W-Pay/pull/6) (run
[46420474061](https://github.com/Win-Pay/W-Pay/actions/runs/46420474061)),
scanning `pnpm-lock.yaml` and `packages/contracts/Cargo.lock` on both revisions
and uploading SARIF; all 15 PR checks passed. Image signing runs in the deploy
workflow and was not executed.
