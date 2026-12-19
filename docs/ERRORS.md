# Error catalogue

Every API failure uses the same flat JSON body:

```json
{
  "statusCode": 409,
  "code": "CONFLICT",
  "message": "merchant is not registered on chain"
}
```

`details` is present only for some errors (for example Zod validation failure
flattening). Some older documentation showed a nested `{ "error": { ... } }`
shape; the live API and the SDK (`ApiError`) use the flat shape above. Every
response has an `x-request-id` response header; error bodies generally do not
include a request id field. Send your own `x-request-id` header if you want to
correlate logs, or read the response header.

The SDK maps errors to `ApiError` with `statusCode`, `code`, `message` and
optional `details`. `ApiError` also exposes `requestId` (from the body or the
`x-request-id` header), `retryAfterMs` (parsed `Retry-After` seconds or HTTP
date) and `headers`. The client retries idempotent GET/HEAD requests on 429,
5xx and network/timeout failures with bounded exponential backoff and jitter,
honors `Retry-After` on 429/503, and single-flights concurrent 401 refreshes;
see [SDK retries, timeouts and auth refresh](DEVELOPER_PORTAL.md#sdk-retries-timeouts-and-auth-refresh).

## Status codes and default codes

When an exception does not specify a code, the API derives one from the HTTP
status:

| HTTP status | Default `code` | Meaning |
| --- | --- | --- |
| 400 | `BAD_REQUEST` | Malformed or logically invalid request |
| 401 | `UNAUTHORIZED` | Missing/invalid bearer token, API key, wallet signature or refresh token |
| 403 | `FORBIDDEN` | Authenticated but not allowed, wrong role, merchant scope denied, or forbidden request origin |
| 404 | `NOT_FOUND` | Resource not found (or hidden route, e.g. maintenance without `CRON_SECRET`) |
| 409 | `CONFLICT` | State conflict: invalid state transition, duplicate, idempotency mismatch, expired invoice/link, missing contract/merchant registry state |
| 413 | `PAYLOAD_TOO_LARGE` | Request body too large (body parser limit) |
| 429 | `RATE_LIMITED` | Per-account/IP request quota exceeded; `Retry-After` header is set |
| 500 | `INTERNAL` | Unexpected server error; details are logged, not returned |
| 502 | `BAD_GATEWAY` | Upstream failure default code |
| 503 | `NOT_CONFIGURED` | Required dependency/contract configuration is unavailable |

`422` is not used by the current API. A `429` from the login lockout uses the
explicit code `ACCOUNT_LOCKED` and also sets `Retry-After` (seconds).

## Explicit codes

These codes are set directly by the application rather than derived from the
status:

| HTTP | Code | Where it occurs and what to do |
| --- | --- | --- |
| 400 | `VALIDATION_FAILED` | Zod body/query validation failed; `details` contains the flattened field errors. Fix the request payload. |
| 403 | `ORIGIN_FORBIDDEN` | A state-changing request included an `Origin` header not in `API_PUBLIC_URL`, `WEB_PUBLIC_URL` or `CORS_ORIGINS`. Use a configured browser origin or no browser origin. |
| 409 | `REFUND_NOT_LINKED` | `POST /v1/refunds/:id/approve-transaction` was called before the indexer linked the contract refund id. Retry after the indexer catches up. |
| 429 | `RATE_LIMITED` | Request quota exceeded. Honor the `Retry-After` header before retrying; Redis-backed counters are shared across replicas when configured. |
| 429 | `ACCOUNT_LOCKED` | Too many failed sign-in attempts for an email/account. Honor `Retry-After`; a successful login after the window clears the lock. |
| 502 | `MAINTENANCE_DEGRADED` | `GET /v1/internal/maintenance` completed with one or more failing sub-tasks; `details` contains the partial result. Check the payload and API logs. |
| 503 | `NOT_CONFIGURED` | A required service/contract must be configured (also produced by `ServiceUnavailableException` and shared `WPayError`). Check `CONTRACT_*_ID`, RPC and server environment. |

Errors thrown by shared `WPayError` also use `BAD_REQUEST`, `UNAUTHORIZED`,
`FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `RATE_LIMITED`, `VALIDATION_FAILED`,
`UPSTREAM_ERROR`, `NOT_CONFIGURED` and `INTERNAL` as its code union; the API
filter emits those codes and status codes verbatim.

## Common `CONFLICT` / `BAD_REQUEST` situations

The message text is human-readable and may change; branch on `statusCode` and
`code`, and inspect `message` only for diagnostics.

| Situation | HTTP | `code` | Typical message |
| --- | --- | --- | --- |
| Idempotency key reused with a different request body | 409 | `CONFLICT` | `idempotency key was already used for a different request body` |
| Idempotency request still processing | 409 | `CONFLICT` | `an identical request is still being processed` |
| Merchant not active (e.g. `POST /v1/payments`) | 409 | `CONFLICT` | `merchant is not active` |
| Merchant not registered on chain | 409 | `CONFLICT` | `merchant is not registered on chain` or `merchant is not registered on chain yet` |
| Invoice `dueAt` or payment link `expiresAt` not in the future | 409 | `CONFLICT` | `dueAt must be in the future` / `expiresAt must be in the future` |
| Invoice not open / already paid by another transaction | 409 | `CONFLICT` | `invoice is not open` / `invoice was already paid by a different transaction` |
| Invoice expired at intent time | 409 | `CONFLICT` | `invoice has expired` |
| Payment link exhausted/disabled/expired or slug taken | 409 | `CONFLICT` | `payment link is no longer accepting payments` / `slug is already in use` |
| Settlement address change while registry-linked | 409 | `CONFLICT` | `settlement address is controlled on chain; use the settlement intent route` |
| Soroban contracts not configured on invoice intent or link redeem | 409 | `CONFLICT` | `Soroban contracts are not configured` |
| Soroban contracts not configured on confirm/intent endpoints using 503 | 503 | `NOT_CONFIGURED` | `Soroban contracts are not configured` |
| Refund not linked on chain | 409 | `REFUND_NOT_LINKED` | `the on-chain refund id is not indexed yet; retry after the indexer catches up` |
| Escrow `releaseAt` zero, past or equal to now | 400 | `BAD_REQUEST` / `VALIDATION_FAILED` | `releaseAt must be in the future` |
| Escrow `releaseAt` beyond the 365-day horizon | 400 | `BAD_REQUEST` / `VALIDATION_FAILED` | `releaseAt must be no more than 365 days in the future` |
| Payment link token is `native` or a `G...` issuer | 400 | `BAD_REQUEST` | `token must be a Stellar Asset Contract id (C...); use the native XLM SAC address for XLM` |
| Transaction not successful or does not match invoice | 400 | `BAD_REQUEST` | `transaction is not successful (FAILED)` or `transaction does not match this invoice` |
| Payment submitted after invoice expiry (judged at ledger time) | 400 | `BAD_REQUEST` | `payment was submitted after the invoice expired` |
| Wallet challenge missing/used/expired | 401 | `UNAUTHORIZED` | `unknown wallet challenge` / `challenge already used` / `challenge expired` |
| Invalid wallet signature or CSRF token | 401 / 403 | `UNAUTHORIZED` / `FORBIDDEN` | `invalid wallet signature` / `invalid csrf token` |
| API key created without `merchantId` by non-staff | 403 | `FORBIDDEN` | `merchantId is required for non-staff API keys` |
| Merchant owner mismatch on create | 403 | `FORBIDDEN` | `ownerAddress must match the Stellar wallet authenticated for this account` |
| Duplicate merchant owner address | 409 | `CONFLICT` | `address already registered as a merchant` |
| Webhook URL invalid/private/reserved or non-HTTPS in production | 400 | `BAD_REQUEST` | `webhook endpoints must use https in production` / `webhook url resolves to a private or reserved address` |

## Health readiness is not the error envelope

`GET /v1/health/ready` is a readiness probe and returns its own plain JSON body
with HTTP `200` or `503`:

```json
{ "ready": false, "database": "up", "soroban": "down", "redis": "up", "indexer": {} }
```

It does not use the `{statusCode, code, message}` envelope. `/v1/health`
similarly returns `{status, database, soroban, redis, indexer, contracts, ...}`
with HTTP `200`; inspect those fields rather than an error code.

## Webhook receiver failures

Webhook deliveries are not API error responses. A receiver that returns a
non-2xx status, times out or fails the network call leaves the delivery
`PENDING` with incremented `attempts` and `nextAttemptAt` computed by
`backoffDelayMs(attempts)` (base 500 ms, exponential capped at 60 s, plus up to
20% jitter) until `WEBHOOK_MAX_ATTEMPTS` (default 6), when it becomes
`FAILED`. Manual retry resets `attempts` to 0 and schedules it immediately.
Reject invalid signatures or stale timestamps (`verifyWebhook` default tolerance
300 s) with a non-2xx status; do not process the payload.
