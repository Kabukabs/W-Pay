# Environment variables

All variables are read at process start. `.env.example` is the canonical list;
this page explains semantics and defaults. Never commit real values.

## Required

| Variable | Default | Description |
| --- | --- | --- |
| `DATABASE_URL` | — | PostgreSQL connection string |
| `JWT_SECRET` | — | ≥ 32 chars; rotating it invalidates all sessions |
| `STELLAR_NETWORK` | `testnet` locally, **required in production** | `testnet`, `futurenet` or `mainnet` |

## API

| Variable | Default | Description |
| --- | --- | --- |
| `API_PORT` | `4000` | HTTP port |
| `API_PUBLIC_URL` | `http://localhost:4000` | Used in wallet-auth domain binding and links |
| `WEB_PUBLIC_URL` | `http://localhost:3000` | Checkout links and CORS origin |
| `CORS_ORIGINS` | empty | Extra comma-separated browser origins; production does not add localhost automatically |
| `JWT_EXPIRES_IN` | `1h` | Access-token lifetime (`30m`, `1h`, `1d`, …) |
| `JWT_REFRESH_TTL_DAYS` | `30` | Refresh-token lifetime in days |
| `REDIS_URL` | empty locally, **required in production** | Shared rate-limit counters; the API refuses to boot in production without it |
| `ALLOW_IN_MEMORY_RATE_LIMIT` | `0` | Set to `1` only for a deliberate single-replica production deployment |
| `TRUST_PROXY` | `1` in production, `0` locally | Express trust-proxy hop count; required so `request.ip` is the client behind Caddy/ingress. An explicit `0` is honored in every environment and disables proxy trust |
| `REFRESH_COOKIE_SAMESITE` | `none` in production, `lax` locally | SameSite mode for refresh/CSRF cookies; `none` requires cross-site frontends |
| `COOKIE_DOMAIN` | empty | Optional parent domain for first-party cookies |
| `RATE_LIMIT_PER_MINUTE` | `120` | Per-IP quota within the rate-limit window; Redis-backed when `REDIS_URL` is set |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Fixed rate-limit window in milliseconds (`1000`–`3600000`); lower values let tests exercise 429 + recovery quickly |
| `LOGIN_MAX_ATTEMPTS` | `5` | Failed sign-ins per account before a temporary lock (integer, 1-1000) |
| `LOGIN_LOCKOUT_MINUTES` | `15` | Sliding window for the per-account lock; a successful login clears it (integer, 1-10080) |
| `LOG_LEVEL` | `info` | `debug`/`info`/`warn`/`error` |
| `APP_VERSION` | package version | Build version reported by `/v1/health`; falls back to `GIT_SHA`, then the package version |
| `METRICS_TOKEN` | empty | When set, `/v1/health/metrics` requires `Authorization: Bearer <token>` (configure the Prometheus scrape with it). `/v1/health` and `/v1/health/ready` stay public for probes |
| `METRICS_PUBLIC` | `0` | In production without `METRICS_TOKEN`, `/v1/health/metrics` returns 403 unless this is `1` (use only behind a network allowlist) |
| `ADMIN_ADDRESSES` | empty | Comma-separated 56-character `G...` Stellar account addresses that hold admin while listed. Wallet-created accounts (`wallet_...@wpay.local`) lose admin everywhere (wallet login, refresh, JWT and API key requests) once the address is removed and the API restarted; email accounts, including the seeded admin, keep their stored role. Provision production admins by listing their address, revoke by removing it |
| `SOROBAN_SOURCE_SECRET` | empty | 56-character `S...` Stellar secret seed for automated flows; validated at boot without echoing the value; never commit |
| `SOROBAN_TX_WAIT_MS` | `25000` | How long a request waits for a submitted transaction to be final (`1000`-`25000`, clamped). Keep it under the function limit in `apps/api/vercel.json` (30s); on timeout the API answers `pending` with the hash |

Production boot is fail-closed: `STELLAR_NETWORK` must be set explicitly,
`API_PUBLIC_URL`, `WEB_PUBLIC_URL`, `CORS_ORIGINS`, every configured
`STELLAR_RPC_URL` / `STELLAR_RPC_URLS` / `STELLAR_RPC_FALLBACK_URLS` entry and
`STELLAR_HORIZON_URL` must be HTTPS non-placeholder public hosts, `JWT_SECRET`
must not contain a template value, and Redis must be configured. The API and
indexer exit with a configuration error instead of starting degraded.

## Settlement automation

| Variable | Default | Description |
| --- | --- | --- |
| `SETTLEMENT_AUTOMATION` | `off` | `off`, `prepare` (create batches) or `execute` (sign and submit) |
| `SETTLEMENT_HOLD_HOURS` | `24` | Minimum age of a settled payment before automatic batching |
| `SETTLEMENT_MAX_ENTRIES` | `20` | Payees per automatic batch (max 20) |
| `SETTLEMENT_MAX_STEPS` | `5` | On-chain transactions attempted per batch per run (max 20) |
| `SETTLEMENT_RETRY_MINUTES` | `30` | Base retry delay; doubles per failure up to 24 hours |
| `SETTLEMENT_DELAY_ALERT_MINUTES` | `120` | Age at which an unexecuted batch creates an alert |
| `SETTLEMENT_OPERATOR_ADDRESS` | empty | 56-character `G...` operator account address for intents when no signer secret is set |

`prepare`/`execute` require an operator address or `SOROBAN_SOURCE_SECRET`;
`execute` requires `SOROBAN_SOURCE_SECRET` and the corresponding account must
hold the contract `Operator` role. Configuration fails at boot rather than
silently skipping payouts.

## Contract ids

Each contract has a dedicated variable (`CONTRACT_PAYMENT_ROUTER_ID`, …). Every
non-empty value must be a 56-character Soroban contract StrKey (`C...`); malformed
values and `G...` account addresses fail startup validation with the variable
name. Empty means "not configured": endpoints that need it return `503`, intents
return `null`, and the health endpoint reports zero configured contracts. This is
the expected state until you deploy.

## Networks

`STELLAR_NETWORK` is required in production (no silent default) and defaults to
`testnet` in development and test. It selects the canonical passphrase, RPC, and
Horizon endpoints from `@wpay/config`. Optional `STELLAR_RPC_URL` and
`STELLAR_HORIZON_URL` overrides must use `https://` and a real public hostname
in production (rejecting `http://`, `localhost`, loopback IPs, and placeholder
domains). Only mainnet should ever hold real value; testnet and futurenet are
for development and are reset by the Stellar team without notice.

### Stellar RPC endpoints and resilience

The API, indexer and SDK share one resilient RPC client. Endpoint precedence is
deterministic: `STELLAR_RPC_URLS` (ordered, comma-separated or JSON array) wins
over `STELLAR_RPC_URL`; when neither is set the network default from
`@wpay/config` is used. `STELLAR_RPC_FALLBACK_URLS` is always appended after
the primary list. Duplicates are removed while preserving order, so the legacy
single-URL variable remains fully supported.

| Variable | Default | Bounds | Description |
| --- | --- | --- | --- |
| `STELLAR_RPC_URLS` | empty | valid http(s) URL list | Ordered failover endpoints; takes precedence over `STELLAR_RPC_URL` |
| `STELLAR_RPC_FALLBACK_URLS` | empty | valid http(s) URL list | Endpoints appended after the primary endpoint(s) |
| `STELLAR_RPC_TIMEOUT_MS` | `5000` | 1–120000 | Per-attempt timeout; aborts the underlying HTTP request |
| `STELLAR_RPC_MAX_ATTEMPTS` | `3` | 1–20 | Attempts for idempotent reads/simulations; `1` disables retries |
| `STELLAR_RPC_BACKOFF_MS` | `200` | 0–30000 | Base exponential backoff delay with jitter |
| `STELLAR_RPC_MAX_BACKOFF_MS` | `2000` | 0–120000 | Backoff cap |
| `STELLAR_RPC_CIRCUIT_FAILURE_THRESHOLD` | `3` | 1–100 | Consecutive transient failures before an endpoint circuit opens |
| `STELLAR_RPC_CIRCUIT_COOLDOWN_MS` | `30000` | 100–600000 | Time before an open circuit allows a half-open probe |

Reads and simulations retry transient failures (timeouts, transport/network
errors, HTTP 429/5xx and transient JSON-RPC errors) across endpoints with
bounded exponential backoff and jitter; definitive JSON-RPC errors are returned
without retry. An open circuit is skipped until its cooldown passes, then a
single half-open probe closes or reopens it. `sendTransaction` is deliberately
single-shot and never retried: an ambiguous timeout or 5xx after submission
throws `RpcSubmissionError` with the transaction hash so callers can check the
ledger instead of risking a duplicate transaction. Every SDK request accepts an
`AbortSignal` and `awaitTransaction` honours external cancellation and its own
deadline, aborting in-flight HTTP calls and clearing timers.

`GET /v1/health` and `/v1/health/ready` report an aggregated Soroban status
(`down` only when every configured endpoint fails; readiness returns 503 when
down). `SorobanService.rpcEndpointHealth()` / `rpcHealthReport()` and the
indexer `rpcHealth()` accessor expose redacted per-endpoint circuit state,
failure counts and last endpoint. The indexer `/health` includes the aggregated
`rpc` report and `/metrics` exposes `wpay_indexer_rpc_healthy_endpoints` and
`wpay_indexer_rpc_open_endpoints`.

## Indexer

| Variable | Default | Description |
| --- | --- | --- |
| `INDEXER_PORT` | `4100` | Health/metrics port |
| `INDEXER_START_LEDGER` | `1` | First ledger when no checkpoint exists (integer, 0-2147483647) |
| `INDEXER_BATCH_SIZE` | `100` | Events per RPC page (integer, 1-1000) |
| `INDEXER_INTERVAL_MS` | `5000` | Poll interval |

## Webhooks

| Variable | Default | Description |
| --- | --- | --- |
| `WEBHOOK_MAX_ATTEMPTS` | `6` | Retries before dead-lettering (integer, 1-20) |
| `WEBHOOK_TIMEOUT_MS` | `5000` | Per-attempt timeout (integer, 500-30000) |
| `WEBHOOK_WORKER` | `on` | Disable when running delivery separately |

## Serverless cron catch-up

| Variable | Default | Description |
| --- | --- | --- |
| `CRON_SECRET` | empty | Enables `GET /v1/internal/maintenance` and authenticates the Vercel cron and the GitHub Actions catch-up (`Authorization: Bearer $CRON_SECRET`); set the same value as a GitHub repository secret; the route is hidden when unset |
| `INDEXER_START_LEDGER` | `1` | First ledger to scan when no cursor exists (integer, 0-2147483647) |
| `INDEXER_BATCH_SIZE` | `100` | Events fetched per contract per pass (integer, 1-1000) |

## Retention and cleanup

| Variable | Default | Description |
| --- | --- | --- |
| `RETENTION_DRY_RUN` | `0` | Set to `1` to report eligible counts without deleting or archiving |
| `RETENTION_BATCH_SIZE` | `250` | Maximum rows handled per table batch (integer, 1-1000) |
| `RETENTION_MAX_BATCHES_PER_RUN` | `4` | Maximum batches per table per maintenance run (integer, 1-20) |
| `WALLET_NONCE_RETENTION_DAYS` | `1` | Extra days after nonce expiry before pruning |
| `IDEMPOTENCY_KEY_RETENTION_DAYS` | `1` | Extra days after key expiry before pruning |
| `REFRESH_TOKEN_RETENTION_DAYS` | `30` | Extra days after every token in a family expires |
| `WEBHOOK_DELIVERY_RETENTION_DAYS` | `90` | Days to retain delivered webhook rows |
| `WEBHOOK_FAILED_DELIVERY_RETENTION_DAYS` | `365` | Days to retain terminal failed deliveries |
| `NOTIFICATION_READ_RETENTION_DAYS` | `180` | Days to retain read notifications |
| `INDEXER_FAILURE_RETENTION_DAYS` | `90` | Days to retain resolved indexer failures |
| `INDEXED_EVENT_ARCHIVE_AFTER_DAYS` | `365` | Days before moving events into the replay-safe archive |

See [DATA_RETENTION.md](DATA_RETENTION.md) for eligibility rules, dry-run
operations, archive/replay behavior, and the audit-log retention policy.

## Frontends

`NEXT_PUBLIC_API_URL` is compiled into each Next.js client bundle. It must be
the public HTTPS API origin and must appear in the API's CORS allow-list
(`WEB_PUBLIC_URL` plus `CORS_ORIGINS`). A production build without it renders a
configuration error; it never silently falls back to localhost. Each app has an
`.env.example` and `vercel.json`; see [VERCEL.md](VERCEL.md).

The same contract applies to container and Kubernetes deployments: supply
`--build-arg NEXT_PUBLIC_API_URL=<public API origin>` to
`infra/docker/next.Dockerfile`, which fails the build when the argument is
missing. Injecting the variable into a running pod does not rewrite the already
inlined bundle, so neither the plain manifests nor the Helm chart set it at
runtime. The chart's default hosts are `configuration-required.invalid`
sentinels that fail `helm lint`/`helm template` until operators provide real
hosts; `helm/wpay/values-production.yaml` and the `*.wpay.test` values in
`k8s/configmap.yaml` are sample origins that must be replaced before use.

`VITE_API_URL` is the equivalent for the mobile PWA. The merchant dashboard and
mobile app build checkout links from `NEXT_PUBLIC_CHECKOUT_URL` /
`VITE_CHECKOUT_URL`. On localhost and 127.0.0.1 the merchant dashboard falls back
to `http://localhost:3000` when `NEXT_PUBLIC_CHECKOUT_URL` is unset; every other
origin fails closed with an actionable error instead of linking or copying a
hosted fallback. `NEXT_PUBLIC_CHECKOUT_URL` is therefore **required in
production** and must be an absolute `http(s)` base URL without credentials,
query string, or fragment. The mobile app is not changed by that fail-closed
rule; set `VITE_CHECKOUT_URL` explicitly whenever the checkout app is hosted
elsewhere.

The API returns `networkPassphrase` and `contractId` inside every transaction
intent, so the browser does not need `NEXT_PUBLIC_STELLAR_NETWORK`,
`NEXT_PUBLIC_STELLAR_RPC_URL` or `NEXT_PUBLIC_CONTRACT_ID`. Those values stay
server-side in `STELLAR_NETWORK`, `STELLAR_RPC_URL` and `CONTRACT_*_ID`.

Browser apps keep the access token and CSRF token in memory only. The rotating
refresh token is an `HttpOnly`, `Secure` cookie, so a reload calls
`GET /auth/csrf` and then re-exchanges the cookie. Cross-site Vercel frontends
need `REFRESH_COOKIE_SAMESITE=none` (the production default); third-party cookie
blocking can still affect them, so a first-party layout
(`app.example.com` + `api.example.com`) with `COOKIE_DOMAIN` and
`SameSite=Lax` is preferred. Do not put API origins behind a wildcard: the API
checks the exact browser origin on state-changing requests.

The Next.js production builds also set a Content-Security-Policy whose
`connect-src` includes the `NEXT_PUBLIC_API_URL` origin. Setting the variable at
build time is therefore required for API calls as well as for the UI.
`upgrade-insecure-requests` is only emitted when the request is HTTPS (detected
from `x-forwarded-proto` or the request URL); local HTTP production previews
must not send it because WebKit upgrades their relative assets to HTTPS.

## Secrets management

- Local: `.env` (git-ignored).
- Kubernetes: `Secret` created out-of-band or via External/Sealed Secrets; the
  committed `k8s/secret.example.yaml` contains placeholders only.
- CI: repository/environment secrets; no secret is echoed in logs.
- Rotate `JWT_SECRET`, `SOROBAN_SOURCE_SECRET` and database credentials on a
  schedule and after any suspected exposure.
