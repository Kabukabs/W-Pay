# Contracts

All contracts live in `packages/contracts/contracts/` and share
`packages/contracts/common` (`wpay-common`): types (`Payment`, `Merchant`,
`FeeSplit`, `Error`, `Role`), access control, pause guards, validation helpers,
token helpers and generated `#[contractclient]` traits for cross-contract calls.

Soroban SDK 29. Build target: `wasm32v1-none` (see `scripts/build-contracts.sh`).

## Inventory

| Contract | Responsibility |
| --- | --- |
| `role-manager` | Grants/revokes roles; admin bootstrap; prevents self-revocation |
| `configuration-manager` | Typed key/value config, validation boundaries, admin-only writes |
| `fee-manager` | Default and per-merchant fees in bps, cap enforcement, fee/treasury address |
| `merchant-registry` | Merchant lifecycle (pending → active → suspended → closed), settlement address, pause authority |
| `payment-router` | Creates payments, computes splits via fee manager, records refunds, emits events |
| `invoice-manager` | On-chain invoice records and paid/cancelled state |
| `escrow-manager` | Deposit, release, refund, dispute, resolve |
| `refund-manager` | Refund requests with merchant-settlement-address approval |
| `subscription-manager` | Plans and prepaid billing cycles |
| `settlement-manager` | Settlement batches and execution records |
| `treasury-vault` | Fee custody and authorized withdrawals |
| `emergency-pause` | Global/per-contract pause with authority or admin |
| `upgrade-manager` | Wasm hash proposals, delay, upgrade execution |
| `price-oracle` | Admin-published asset prices with staleness bounds |
| `governance` | Proposals, voting, execution threshold |
| `impact-nft` | Non-transferable impact receipts |

## State machines

**Merchant**: `PENDING → ACTIVE → SUSPENDED → ACTIVE`, and any non-closed state
→ `CLOSED` (terminal). Registration requires a non-empty name, a unique
merchant id, a valid settlement address and a fee at or below the cap.

**Payment**: `PENDING → SETTLED` or `PENDING → FAILED`, plus `REFUNDED`
(partial refunds tracked with a refunded amount). A payment can only be created
for an active merchant; refunds cannot exceed the merchant's net proceeds or the
remaining refundable amount. The platform fee is held by the treasury and is not
refundable through the settlement-funded refund flow.

**Escrow**: `FUNDED → RELEASED` or `FUNDED → REFUNDED`; `FUNDED → DISPUTED →
RELEASED/REFUNDED`. Only the payer may open a dispute; the operator resolves it.

**Refund request**: `PENDING → APPROVED → EXECUTED` or `PENDING → REJECTED`.
Approval must be authorized by the merchant's **settlement address**, because
that address owns the funds. A registry-owner signature is not sufficient.

**Subscription**: `ACTIVE ↔ LAPSED`, `ACTIVE|LAPSED → CANCELLED`. Cycles are
prepaid; recurring charges cannot require a subscriber signature per cycle, so
the balance is drawn from prepaid cycles rather than allowance pulls.

- **Plan bounds:** `create_plan` requires a positive `amount` at most
  `MAX_PLAN_AMOUNT = 1_000_000_000_000_000` base units (`LimitExceeded` above
  it) and `interval_secs` in `MIN_INTERVAL_SECS = 60` to
  `MAX_INTERVAL_SECS = 31_536_000` (one year); shorter intervals return
  `InvalidInput`, longer ones `LimitExceeded`.
- **Cycle bounds:** `subscribe` and `top_up` accept `1..=MAX_CYCLES` (`1..=120`)
  cycles; zero returns `InvalidInput`, above the cap `LimitExceeded`. Prepayment,
  held balances and cycle schedules use checked arithmetic and reject overflow
  (`InvalidInput`).
- **Charging and lapse:** `subscribe` transfers the full prepayment into the
  contract and immediately charges the first cycle. `charge` (permissionless,
  once per interval) transfers the merchant net and treasury fee when prepaid
  covers the plan amount and returns `Ok(plan.amount)`; when prepaid is below
  the plan amount it persists `LAPSED`, moves no funds, emits `lapse`, and
  returns `Ok(0)`. The `Lapsed` transition is returned as success precisely so
  Soroban commits it instead of rolling storage back with an error. A subsequent
  `charge` on a lapsed subscription returns `InvalidState`.
- **Top-up/renewal:** `top_up(subscriber, subscription_id, cycles)` requires the
  subscriber's authorization and rejects cancelled subscriptions, inactive plans
  and inactive merchants (`InvalidState`); it transfers
  `plan.amount * cycles` into the contract, adds it to `prepaid` and `Held`,
  emits `topup`, and returns the new prepaid balance. A `LAPSED` subscription
  returns to `ACTIVE` when the resulting prepaid covers `plan.amount`. Cancelled
  subscriptions must be recreated with `subscribe`.
- **Cancellation and refunds:** `cancel` sets `CANCELLED` and refunds all
  remaining `prepaid` to the subscriber for both `ACTIVE` and `LAPSED`
  subscriptions (zero if prepaid is zero); a lapsed subscription therefore
  remains refundable for any prepaid balance left below one cycle. Cancelled
  subscriptions cannot be charged or topped up.

**Treasury threshold**: `set_threshold(admin, token, amount)` validates admin
authorization and bounds (`0 <= amount <= MAX_THRESHOLD = 1_000_000_000_000_000`
stroops; negative → `InvalidInput`, above bound → `LimitExceeded`). A decrease
or unchanged threshold (including zero) applies immediately and clears any
pending increase. An increase is stored as `PendingThreshold { amount,
execute_after }` with `execute_after = now + TIMELOCK_SECS` (24 hours);
`execute_threshold_change` fails with `TimelockNotElapsed` before that time and
applies the increase afterwards. `cancel_threshold_change` removes the pending
increase before execution (`NotFound` if none). `pending_threshold(token)` is a
read-only accessor. This closes the bypass where an admin raises a threshold to
make an above-threshold withdrawal immediate; thresholds can never enable
immediate withdrawal without waiting out the same timelock as the withdrawal.
Events: `threshold` (immediate change; topic `(threshold, token)`, data `(caller,
amount)`), `thrpend` (`(caller, amount, execute_after)`), `threxec` (`(caller,
amount)`), `thrcancel` (`(caller, amount)`).

**ConfigurationManager key/type/range rules**: every write is validated before
storage; wrong key/value pairings return `InvalidInput`, bounds violations
return `InvalidInput` or `LimitExceeded` as noted, and rejected writes leave the
stored value, `version` and events unchanged.

| Key | Required value | Allowed range / rule |
| --- | --- | --- |
| `PlatformFeeBps`, `MaxFeeBps` | `U32` | `0..=ABSOLUTE_MAX_FEE_BPS` (1_000 bps = 10%); above → `LimitExceeded` |
| `Treasury`, `PriceOracle`, `EmergencyPause` | `Address` | any address |
| `SettlementWindowSecs` | `U64` | `1..=30 days` (`MIN_SETTLEMENT_WINDOW_SECS..=MAX_SETTLEMENT_WINDOW_SECS`); `0` → `InvalidInput`, above max → `LimitExceeded` |
| `MinPaymentAmount` | `I128` | `0..=MAX_MIN_PAYMENT_AMOUNT` (1_000_000_000_000_000); negative → `InvalidInput`, above max → `LimitExceeded` |
| `Custom(Symbol)` | any | rejected with `InvalidInput` until an explicit schema registry exists |

**Governance parameters and execution**:
- `initialize` bounds `voting_period_secs` to
  `MIN_VOTING_PERIOD_SECS..=MAX_VOTING_PERIOD_SECS` (60 seconds – 30 days) and
  `quorum` to `1..=MAX_MEMBERS` (1–100). Admin-only
  `set_voting_period(caller, secs)` and `set_quorum(caller, quorum)` apply the
  same validation, emit `vperiod` / `quorum` events, and affect only proposals
  created afterwards.
- `quorum` is an absolute count of yes votes and is snapshotted into each
  `Proposal` at `propose` time. Quorum/live-voting semantics: a quorum larger
  than the current member count makes proposals unpassable (they finalize as
  `Rejected`); admins must keep quorum achievable. Membership is checked live
  when casting a vote, so a removed member cannot cast new votes, but votes
  already cast before removal stay counted.
- `payload` is a 32-byte commitment to the exact action approved (the
  `UpgradeManager` wasm hash for upgrades, or a deterministic hash of target
  contract + entry point + arguments for parameter changes). `mark_executed`
  requires the admin to pass the executed action hash matching `payload`
  (otherwise `InvalidInput`), transitions `Passed → Executed` once, and emits
  `executed` with topics `(executed, proposal_id)` and data `(caller, hash)`.
  Governance combines with `UpgradeManager`'s delay; it never replaces it.

## Fee math

`fee = floor(amount * bps / 10_000)`, `net = amount - fee`. The router rejects
any computed fee above the configured cap and any `fee > amount`. Zero amounts
cannot be split (error, not panic). Arithmetic uses checked operations so
overflow returns an error rather than trapping.

`FeeManager` is the authoritative source for the default and per-merchant rate.
The `fee_bps` field and `set_fee_bps` entry point on `MerchantRegistry` are
legacy registration metadata only; payment and subscription contracts do not
consult them. API quotes read the effective rate from `FeeManager`, and admin
rate changes are submitted through audited transaction-intent endpoints.

Examples verified in tests: 200 bps of 10,000 → 200 fee / 9,800 net; 250 bps of
10,000 → 250 / 9,750.

## Authorization and pause

- Every mutating entry point calls `require_auth()` on the acting address and
  checks the role through the role manager or the contract's admin slot.
- Pause checks run first; a paused contract returns `Error::Paused`.
- The emergency-pause contract can pause specific contracts or all of them;
  unpause requires the same authority.
- Admin grant/revoke events are emitted for auditability; an admin cannot revoke
  their own last admin role.

## Events

Events are emitted after state changes and are the indexer's only input. Topics
use `symbol_short!` (≤ 9 characters, e.g. `payment`, `refund`, `unpause`). Data
payloads contain ids, amounts, status discriminants and addresses — no secrets.

### Event schema ownership

The emitting contract is the source of truth for the event's topic order and
payload layout; the indexer (`apps/indexer/src/decode.ts`) owns the projection
semantics. Both sides are checked against contract-generated golden fixtures in
`apps/indexer/fixtures/contract-events.json`, produced by the
`packages/contracts/event-fixtures` crate.

The fixture generator deploys and invokes the real contracts on the Soroban test
host, then serializes each emitted event's topics and value as base64 XDR — the
same representation RPC returns. It covers every event emitted by the seven
indexed contracts (`paymentRouter`, `refundManager`, `escrowManager`,
`invoiceManager`, `subscriptionManager`, `settlementManager`,
`merchantRegistry`) plus a small `ShapeEmitter` corpus that exercises scalar,
map, tuple, bytes, i128, symbol and optional payload encodings. The generated
file is deterministic: accounts/contract IDs come from fixed addresses and
fixtures are compared byte-for-byte in `cargo test` and CI.

Known scalar payloads: `refundManager.reject` and `merchantRegistry.settle`
publish an `Address` directly rather than a tuple; the decoder accepts both
scalar and first-tuple-element payloads for these fields. Most other events use
a tuple payload and emit the id as the second topic. Unknown/extra topics and
malformed values are decoded without throwing; unrecognized events remain
`kind=unknown` or produce `null` projections and are dead-lettered by the
indexer.

### Payment event token (#87)

`PaymentRouter.create_payment` publishes the `payment` event with topics
`(payment, id)` and data tuple `(payer, merchant_id, amount, fee, token)`. The
token is included so indexer and API verification bind the settled asset to the
payment rather than inferring it. Consumers must treat a missing/mismatched
token as an explicit rejection; the legacy four-element event shape is recorded
in older deployments only and should be migrated by redeploying `PaymentRouter`.
The API verifier tolerates a tokenless legacy event for confirmation
compatibility while still validating a present token and the invocation args;
the indexer rejects tokenless legacy events explicitly. See
[INDEXER.md](INDEXER.md#payment-token-schema-migration-87) for rollout order.

### Per-token PaymentRouter volume (#86)

`PaymentRouter` stores cumulative merchant volume under
`DataKey::VolumeByToken(merchant_id, token)` and exposes
`volume(merchant_id, token)`. Volume is isolated per `(merchant_id, token)`, so
amounts in XLM and other assets are never added together; the indexer mirrors
this by keying projected volume on `(merchant_id, token)`. The counter tracks
gross processed volume as payments are created; refunds do **not** decrement it,
matching the `payment` event history.

**Migration/redeploy:** this replaces the legacy unscoped `Volume(merchant_id)`
key. Soroban storage is not automatically migrated, and legacy totals cannot be
attributed to a token, so existing deployments must redeploy `PaymentRouter`
and rebuild historical per-token volume by re-indexing `payment` events (or
treat old totals as unavailable). Do not claim continuity for legacy volume
totals.

### Changing an event schema

1. Change the emit and contract tests together.
2. Update `apps/indexer/src/decode.ts` and `decode.fixtures.test.ts`.
3. Regenerate and check fixtures:
   ```bash
   pnpm contracts:fixtures
   pnpm contracts:fixtures:check
   ```
4. Run `pnpm contracts:test` and `pnpm --filter @wpay/indexer test`.

Never edit `apps/indexer/fixtures/contract-events.json` by hand. If the Rust
generator or contracts change event layout, CI fails on the fixture snapshot or
the fixture-consuming decoder tests. See
[docs/INDEXER.md](INDEXER.md#event-fixtures-and-drift-checks) for the decoder
side and [CONTRIBUTING.md](../CONTRIBUTING.md#event-schema-changes) for the
workflow.

## Testing

- `cargo test` runs 173 tests across 19 test binaries (171 behaviour + 2 resource benchmarks), including nested-auth refund
  flows, cross-contract registry/fee lookups, paused-contract rejection, overflow
  handling, and invalid state transitions.
- Snapshot tests record ledger/auth state for key scenarios under
  `test_snapshots/`.
- `packages/contracts/integration-tests` covers the full lifecycle across
  contracts.
- `mock_all_auths` does not satisfy nested auth for a non-root contract call;
  refund tests authorize explicitly with the settlement address.

## Deployment

There are **no** W-Pay deployments. Scripts build and (when you supply keys and a
network) deploy; nothing is deployed as part of CI. See
[DEPLOYMENTS.md](../DEPLOYMENTS.md) for the required verification steps and
what to publish after a real deployment.

## Known limitations

- Fee splitting happens inside `payment-router` and trusts the fee manager's
  configuration; a compromised fee manager admin can set fees up to the cap.
- `price-oracle` trusts its publisher; consumers must check staleness.
- Upgrade execution is delayed but not timelocked by governance in all paths.
- No formal verification and no external audit.
