# Architecture

## Principles

1. **The chain is the source of truth for money.** Contract state decides whether
   funds moved. The database is an operational projection that the indexer
   reconciles from contract events; it never authorizes a transfer.
2. **The platform never holds customer keys.** Wallets sign; the API builds
   unsigned transactions (XDR) and submits only what a user signed.
3. **Honest state.** A payment is `SETTLED` only after the network returns
   `SUCCESS` and the indexer observes the contract event. Missing configuration
   produces explicit `503`/`null`, never a simulated success.
4. **Least privilege.** Each contract has its own admin/operator roles; the API
   separates customer, merchant, operator and admin access.

## Components

```
                    ┌────────────────────┐
  customer ────────▶│ web (Next.js)      │──┐
  merchant ────────▶│ merchant-dashboard │──┤   HTTPS/JSON
  operator ────────▶│ admin-dashboard    │──┤
  mobile/extension ─┴────────────────────┘  ▼
                                     ┌──────────────┐        ┌────────────┐
                                     │ api (NestJS) │───────▶│ PostgreSQL │
                                     └──────┬───────┘        └─────▲──────┘
                                            │ build/submit XDR      │ projection
                                     ┌──────▼───────┐        ┌──────┴──────┐
                                     │ Soroban RPC  │◀───────│  indexer    │
                                     └──────┬───────┘ events └─────────────┘
                                            │
                                     ┌──────▼──────────────────────────────┐
                                     │ 16 Soroban contracts (Stellar)      │
                                     └─────────────────────────────────────┘
```

### `apps/api`
NestJS + Prisma. Modules:

- `auth` — register/login (bcrypt, cost 12), JWT access tokens, scoped API keys,
  SEP-53 wallet challenge/verify.
- `merchants` — registration, profile, approval/suspension, settlement address.
- `payments` — create payment or payment intent, idempotent by
  `(merchantId, idempotencyKey)`, confirm by transaction hash, public submit.
- `invoices` — merchant invoices plus public checkout endpoints.
- `operations` — escrows (release/refund/dispute/resolve), refunds
  (approve/reject), subscriptions (plans, subscribe, top-up, cancel).
- `platform` — health/readiness/metrics, analytics, settlements, treasury
  withdraw intents, API keys, notifications, admin actions, public transaction
  submission.
- `webhooks` — subscription management, HMAC-signed delivery, retries with
  backoff, delivery log.

Request flow: controller → zod validation (`@wpay/types`) → Prisma transaction →
`@wpay/sdk` builder/Soroban gateway → response DTO. Cross-cutting concerns:
global exception filter with a stable error envelope, audit log on every
privileged mutation, rate limiting, request correlation ids.

### `apps/indexer`
Polls Soroban RPC `getEvents` from a persisted checkpoint, decodes contract
events, and applies them in idempotent upserts keyed by ledger + event id.
`planPaymentUpdate` is a pure function so status transitions can be tested
without a database. Ambiguous or malformed projections are stored as
`IndexerFailure` dead letters and retried each tick; `/health` reports
`degraded`, `/metrics` exposes the unresolved count, and the API exposes admin
list/resolve endpoints.

### `packages/contracts`
16 Soroban contracts plus `wpay-common` (shared types, access control, pause,
validation, token helpers, generated clients). The integration-test crate
exercises cross-contract lifecycles (merchant registration → payment → fee
split → refund) on the Soroban test host. The `event-fixtures` crate invokes the
real contracts on the test host and generates deterministic base64-XDR event
snapshots consumed by the indexer decoder tests; contract emit changes must
regenerate the checked-in fixture and update `apps/indexer/src/decode.ts`
together (see [CONTRACTS.md](CONTRACTS.md#events)).

### `packages/sdk`
`HttpClient` (timeouts, retries, error mapping), `WPayApi` resource client,
`SorobanGateway` (simulate/assemble/submit/poll), typed call builders, and
wallet adapters (Freighter + raw secret-key signer). Shared by apps and
`tests/e2e`.

### Contract upgrades

All contracts except `UpgradeManager` expose a target-bound upgrade hook from
`wpay-common`. An admin links a contract to `UpgradeManager` once with
`set_upgrade_manager`; after that, an upgrade requires
`UpgradeManager.propose(target, wasm_hash)` → wait the timelock →
`UpgradeManager.execute(target)` (which stores an approval bound to that target
and hash) → the target admin calls `target.upgrade(caller, wasm_hash)`. The
target consumes the approval via `consume_upgrade` before calling
`update_current_contract_wasm`, so approvals are one-time, target-specific and
hash-specific, and cancellations or re-proposals invalidate stale approvals.
`UpgradeManager` self-upgrades through `propose` + `upgrade_self`. Contract ids
and storage are preserved across an upgrade, and the initialization guard still
blocks re-initialization. `scripts/upgrade-contracts.cjs` drives the flow for
Testnet rehearsal; production signing uses the multisig ceremony in
[KEY_MANAGEMENT.md](KEY_MANAGEMENT.md). See
[CONTRACTS.md](CONTRACTS.md#upgrades) for the exact events and rejection rules.

### Escrow timing

`EscrowManager.create` requires `release_at` strictly after the current ledger
timestamp and no more than 365 days ahead (`MAX_ESCROW_RELEASE_HORIZON_SECS`);
`CreateEscrowSchema` and the API enforce the same window. At exactly
`release_at`, the payee's release becomes allowed and the payer's unilateral
refund becomes disallowed; only the recorded arbiter can release or refund
afterwards. Details are in [CONTRACTS.md](CONTRACTS.md).

## Money flow

1. Merchant registers off-chain and on-chain (registry) with a settlement
   address.
2. Customer requests a payment intent. The API validates the merchant's active
   status and fee, then builds an unsigned transaction calling
   `payment-router.create_payment(amount, asset, merchant_id, memo, invoice)`.
3. The wallet signs; the customer (or the API on their behalf) submits. The
   router pulls funds from the payer into contract custody and emits a
   `payment` event with the assigned id and fee split.
4. The indexer records the payment, its fee split and settlement state.
5. The router splits the payment at settlement time: net to the merchant's
   settlement address and fee to the treasury, emitting events. Separately,
   operators can build a funded settlement-window batch (up to 20 entries) for
   pooled payouts.
6. Refunds are approved by the merchant settlement address (funds owner), then
   executed by the refund manager; escrows follow their own state machine.

Amounts are `i128` base units; the fee manager applies basis points with
floor rounding, and the router enforces `fee <= gross`. Splitting is exact:
`net = gross - fee`.

### Invoice lifecycle

The canonical invoice architecture is **database-backed with PaymentRouter
memo settlement**. An invoice is a database row whose `number` is the payment
memo; `payIntent` builds a `payment-router.create_payment` call and the indexer
projects the matching `payment` event onto the invoice. The `InvoiceManager`
contract (`create`, `pay`, `cancel`, `mark_expired`) and the
`createInvoice`/`payInvoice` SDK builders are **deprecated for the product flow**
and are not called by the API; `contractInvoiceId` stays `null` unless an
operator links one manually.

- Cancellation and expiry are enforced by the API: `payIntent` rejects any
  invoice that is not `OPEN` or is past `dueAt` (`409`), and maintenance expiry
  is idempotent and emits `invoice.expired`.
- The router accepts arbitrary memos, so an intent issued before cancellation can
  still be signed on chain. Such a payment is never projected onto a
  `CANCELLED`/`EXPIRED` invoice (the indexer excludes them); operators reconcile
  it through the refund path.

## Failure handling

| Failure | Behaviour |
| --- | --- |
| RPC unavailable | Intent returns `503`; readiness returns `503`; nothing recorded as paid |
| Transaction `FAILED` | Payment stays `PENDING` with the failure reason stored |
| Indexer lag | Dashboards show projection timestamp; settlement waits on confirmation |
| Duplicate webhook | Idempotency key per event; delivery log deduplicates |
| Duplicate payment request | Same idempotency key returns the original record |
| Indexer projection failure | Durable dead letter, automatic retry, `degraded` health until resolved |
| Pause triggered | Contract-level pause rejects mutations; API surfaces the reason |

## Deployment topology

Stateless API and Next.js pods behind an ingress; a single indexer replica
(leader) with a Postgres advisory lock; managed Postgres with PITR. See
[docs/DEPLOYMENT.md](DEPLOYMENT.md).

The indexer takes a session advisory lock before each pass and keeps it for the
life of the process. Extra instances stay healthy as followers (`role` on
`/health`, `wpay_indexer_leader` on `/metrics`) and take over once the holder's
session closes. Checkpoints are only written when the row has not changed since
the pass read it. Give the indexer a direct or session-mode database connection,
because transaction-mode poolers do not keep session locks.
