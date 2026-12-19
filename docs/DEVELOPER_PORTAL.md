# W-Pay developer portal

W-Pay is a non-custodial Stellar/Soroban payment gateway. This portal collects
the zero-to-first-payment walkthrough, runnable examples, the API reference and
the error catalogue. The same Markdown builds into a static site with
`pnpm docs:build` (output in `docs/dist/`, which is git-ignored). Swagger at
`/v1/docs` links back here.

## Start here

- [Quickstart: zero to first payment](QUICKSTART.md) — wallet login, merchant
  onboarding, verified assets, invoices, payment links and webhooks.
- [Runnable TypeScript examples](../examples/README.md) — environment variables,
  local/Testnet setup and commands for every example.
- [API reference](API.md) — endpoints, authentication, pagination and
  idempotency.
- [Error catalogue](ERRORS.md) — the flat error envelope and every code the API
  currently emits.
- [Environment variables](ENVIRONMENT.md) — server, worker and frontend
  configuration.
- [Installation](INSTALL.md) and [deployment](DEPLOYMENT.md) — running the stack
  and contracts yourself.

## Environments and base URLs

`WPayApi` takes the API **origin** (no trailing `/v1`); raw REST calls use
`${API_PUBLIC_URL}/v1`. The checkout app uses `WEB_PUBLIC_URL`.

| Target | API origin | Checkout origin | Stellar network | Notes |
| --- | --- | --- | --- | --- |
| Local (`WPAY_ENV=local`) | `http://localhost:4000` (default) | `http://localhost:3000` (default) | `STELLAR_NETWORK` (default `testnet`) | You run API, Postgres and the indexer; `examples/config.ts` refuses mainnet without `WPAY_ALLOW_MAINNET=1` |
| Testnet (`WPAY_ENV=testnet`) | Set `API_PUBLIC_URL` | Set `WEB_PUBLIC_URL` | `testnet` | Friendbot can fund sandbox keys |
| Production (`WPAY_ENV=production`) | HTTPS `API_PUBLIC_URL` | HTTPS `WEB_PUBLIC_URL` | `mainnet` | No audited mainnet deployment exists; examples abort unless `WPAY_ALLOW_MAINNET=1` is set explicitly |

The hosted Testnet stack (`https://wpay-api-six.vercel.app`) was last checked on
2026-12-04 and was still on an older build: it returned `404` for `/v1/assets`,
`/v1/payment-links/...` and newer admin routes, and only seven of nine Prisma
migrations were applied. Redeploy it with `prisma migrate deploy` and the
current API build (see the root README and [VERCEL.md](VERCEL.md)) before
using the portal commands against the hosted API. The local stack and a
self-hosted Testnet deployment with initialised contracts run the current code.

## Non-custodial model

W-Pay never asks for or stores a payer or merchant private key. The API and
indexer build unsigned Soroban transactions (invoice payment intents,
settlement intents, pause/unpause), verify signed transactions against the
network and contract events, and project confirmed state into Postgres.
Wallets sign; the SDK and the checkout UI only carry XDR and signatures. The
platform fee is split on chain by the payment router contract (250 bps for
self-service merchants). This repository has no mainnet deployment and no
external audit; use Testnet or local development networks only.

## Authentication

| Method | Header | Use |
| --- | --- | --- |
| Wallet session | `Authorization: Bearer <accessToken>` | Merchant dashboard/API actions. Obtained with `POST /v1/auth/wallet/challenge` then `POST /v1/auth/wallet/verify`. |
| Email/password session | `Authorization: Bearer <accessToken>` | Customer/user account session. Registration creates a `USER` account with no Stellar wallet. |
| API key | `X-API-Key: wpay_<random>` | Server-to-server calls. Created with `POST /v1/api-keys`. |

Self-service merchant creation requires a wallet session: `ownerAddress` must
equal the authenticated account's linked `G...` address. Email-only accounts
can sign in, but cannot create a merchant with an unrelated owner address.

Wallet login challenges are single-use and expiring. Sign the challenge message
with the wallet (`signMessage`) and post the base64 signature; the SDK's
`keypairSigner` and `freighterSigner` both implement this. `ADMIN_ADDRESSES`
promotes the listed wallet addresses to `ADMIN` on wallet login.

API keys are high-entropy bearer secrets stored only as a SHA-256 hash with the
first 12 characters kept as a display prefix. The full key is returned once at
creation and cannot be read again. A key belongs to the user that created it
and, for non-staff accounts, must be scoped to one merchant; a merchant-scoped
key is restricted to that merchant by the API. `ADMIN` and `OPERATOR` accounts
may create unscoped keys. Granular read/write permission scopes are **not**
implemented yet. Revoking a key (`DELETE /v1/api-keys/:id`) sets `revokedAt` and
invalidates it immediately.

## SDK and wallet support

`@wpay/sdk` exports `WPayApi` (typed REST client with automatic bearer refresh
retry on `401`), `SorobanGateway` (`read`, `prepareInvocation`, `submit`,
`awaitTransaction`), `calls`/`scv` contract argument helpers, `ApiError`, and
`keypairSigner`/`freighterSigner` wallet adapters. `verifyWebhook` and
`backoffDelayMs` live in `@wpay/shared`.

### SDK retries, timeouts and auth refresh

`HttpClient` (used by `WPayApi`) retries GET/HEAD requests on 429, 5xx,
network errors and per-attempt timeouts with bounded exponential backoff
(500 ms base, 60 s cap, up to 20% jitter). Configure it through `retryPolicy`:
`maxRetries` (also accepted at the top level), `baseDelayMs`, `maxDelayMs`,
`jitter`, `retryMethods` (default `["GET", "HEAD"]`), `retryStatuses`
(default 429 and all 5xx), `retryOnNetworkError`, `respectRetryAfter` and
`maxRetryAfterMs`. Non-idempotent methods are never retried unless listed in
`retryMethods`.

- `Retry-After` (seconds or HTTP date) on 429/503 is honored deterministically.
  If it exceeds `maxRetryAfterMs`, no retry happens and `ApiError.retryAfterMs`
  plus `ApiError.headers["retry-after"]` let the caller back off.
- `timeoutMs` bounds each attempt (default 20 s); `totalTimeoutMs` optionally
  bounds the whole request including retry delays. A total-deadline failure is
  an `AbortError` with `isTimeout: true`; a caller `AbortSignal` always stops
  retries immediately. Failed response bodies are cancelled before retry.
- Concurrent 401 responses share one `onUnauthorized` call (single-flight).
  The refreshed token is applied to all waiting requests. Returning `null`
  surfaces the original 401 `ApiError`; a thrown refresh error is propagated
  without retrying.
- `sleepImpl` and `onRetry` are injectable for tests and metrics/logging. The
  `onRetry` callback receives `attempt`, `delayMs`, `reason` (`status`,
  `network` or `timeout`), `source` (`retry-after` or `backoff`) and optional
  `statusCode`/`retryAfterMs`. See `packages/sdk/src/http.ts`.

- `keypairSigner` is intended for scripts and sandbox examples. Keep secrets in
  environment variables or a secret manager, never in source.
- `freighterSigner` adapts the Freighter browser API (`signTransaction`,
  `signMessage`); the hosted checkout uses Freighter connect/sign/submit.
- Albedo and xBull adapters, real-extension CI, and mobile wallet signing are
  **not implemented** (the mobile PWA is read-only and the browser extension
  only looks up invoices and copies links).

## Merchant onboarding and contracts

Creating a merchant row through `POST /v1/merchants` produces a `PENDING`
record with no `registryId`. Payments and payment-link redemptions require an
`ACTIVE` merchant with an on-chain registry id. Onboarding therefore also
needs the Soroban `merchant_registry` contract:

1. The merchant wallet calls `register(owner, settlement, name, fee_bps)`.
2. An account holding the contract `Operator` role calls `approve(operator, id)`.
3. The indexer observes the registry events and projects `registryId` and
   `ACTIVE` into the API.

There is no self-approval path in the API, and the API does not expose a
`register` endpoint; use `examples/bootstrap-merchant.ts` or your own contract
call tooling. Approval and suspension routes on an already-linked merchant
return an unsigned transaction intent for the operator wallet instead of writing
the status optimistically. If contracts are not configured, endpoints that
require them fail closed (for example invoice intents and payment-link
redemptions return `409 CONFLICT` with `"Soroban contracts are not configured"`,
while confirmation returns `503 NOT_CONFIGURED`) rather than pretending to
succeed.

## Known limitations and coming soon

- **No mainnet deployment and no external audit.** Contracts and the API have
  not been audited for real funds.
- **Granular API key scopes** (per-action read/write permissions) are not
  implemented; keys are either merchant-scoped or staff-unscoped.
- **Albedo/xBull/mobile signing** adapters are not implemented.
- **Refund approval on chain** depends on the indexer linking the contract
  refund id: `POST /v1/refunds/:id/approve` returns `transaction: null` until
  linked, and `POST /v1/refunds/:id/approve-transaction` returns
  `409 REFUND_NOT_LINKED` before that.
- **Resident workers on serverless hosts**: the hosted Vercel deployment uses a
  daily cron plus a 15-minute GitHub Actions catch-up instead of resident
  indexer/webhook workers, so deliveries and projections can lag by minutes.
  Local and container deployments run the resident workers.
- **Hosted stack drift**: the current hosted API is an older build missing
  newer routes and migrations as noted above.

## Building and checking the docs

```bash
pnpm docs:check          # local links, heading anchors and code fences
pnpm docs:build          # static HTML site in docs/dist/
pnpm examples:typecheck  # examples/ TypeScript check
pnpm examples:build      # bundle examples into dist/examples/*.mjs
```

CI runs these checks together with the workspace build, typecheck, lint and
tests. Open the built site at `docs/dist/index.html` or read the Markdown
directly.
