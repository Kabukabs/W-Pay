# Contributing

## Setup

See [docs/INSTALL.md](docs/INSTALL.md). Required before a pull request:

```bash
pnpm typecheck
pnpm test
pnpm lint
DATABASE_URL=postgresql://wpay:wpay@localhost:5432/wpay?schema=public \
JWT_SECRET=test-secret-that-is-long-enough-for-validation \
pnpm test:coverage
pnpm test:suites
pnpm docs:links
pnpm contracts:test
pnpm contracts:fixtures:check
pnpm contracts:build
cargo fmt --all --manifest-path packages/contracts/Cargo.toml -- --check
```

Coverage thresholds and the ratchet policy are documented in
[docs/TESTING.md](docs/TESTING.md#coverage). Do not lower a threshold to make a
change pass; add tests and raise the affected floor when coverage improves.

Describe in the PR what you ran; do not claim checks you did not run.

## Security and conduct reports

Do not report suspected security vulnerabilities in public issues or pull
requests. Follow [SECURITY.md](SECURITY.md) and report privately through
GitHub private vulnerability reporting at
<https://github.com/Win-Pay/W-Pay/security/advisories/new>. Never include
private keys, seed phrases, API tokens, database URLs, refresh cookies or real
customer data in a report, issue or commit. Code of Conduct concerns use the
private process in [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## Rules

- **No fabricated state.** Never mark something deployed, tested or audited
  unless it is. Placeholders are better than invented ids or results.
- **Money paths need tests.** Changes to fee math, refund authorization, payment
  state transitions or settlement require unit tests, and contract changes
  require a test that fails before the fix. New payment/auth/security code must
  also meet the per-file coverage floors in `apps/api/vitest.config.ts`.
- **No panics in contracts** for user-reachable input; return `Error`.
- **Authorization first.** Every new entry point must call `require_auth()` and
  check the appropriate role; add a negative test.
- **Never commit secrets.** Use `.env` locally; CI uses repository secrets.
- **Keep the dependency surface small.** New dependencies need a reason and a
  licence compatible with MIT.
- TypeScript is strict; avoid `any` and non-null assertions in new code.
- Amounts are `i128` decimal strings; never use JavaScript numbers for money.

## Style

- Conventional commit subjects (`fix(api): …`, `feat(contracts): …`), imperative
  mood.
- One logical change per PR; keep generated files (`dist/`, `target/`) out.
- Update docs when behaviour, configuration or endpoints change.
- Add a changelog entry for user/operator-facing changes as described above.

## Changelog and release notes

User-visible and operator-visible changes need an entry under
`## [Unreleased]` in [CHANGELOG.md](CHANGELOG.md). This includes API/SDK
behavior, contract semantics, migrations, environment variables, security fixes
and deployment tooling. Use the Keep a Changelog headings (`Added`, `Changed`,
`Fixed`, `Security`, `Deprecated`, `Removed`), label breaking changes and list
required operator actions (migration names, contract rebuild/redeploy/upgrade,
new environment variables and rollout order). Documentation-only, test-only or
CI-only changes do not need an entry; say why in the PR. See
[docs/RELEASING.md](docs/RELEASING.md) for the full versioning, release-record
and hosted-notes policy. Run `pnpm docs:links` to check local links and anchors.

## Contract changes

Contract changes are high risk. Include:

1. the invariant being preserved or changed;
2. the storage/migration impact (Soroban storage is not automatically migrated);
3. the event changes and indexer impact;
4. an upgrade plan (wasm hash, delay, rollback);
5. the deployment record update (`deployments/`, new dated file when a contract
   id changes) and required `CONTRACT_*_ID` changes, following
   [docs/RELEASING.md](docs/RELEASING.md#contract-compatibility-policy).

Schema changes follow
[docs/RELEASING.md](docs/RELEASING.md#migration-compatibility-policy): include
a generated migration tested against existing data and never edit an applied
migration.

### Event schema changes

Contract events are the indexer's input, so schema ownership is shared between
the contract that emits the event and `apps/indexer/src/decode.ts`. The source
of truth is the `env.events().publish(...)` call in each contract's
`src/lib.rs`. Golden fixtures are generated from the real contracts by
`packages/contracts/event-fixtures` and checked in at
`apps/indexer/fixtures/contract-events.json`.

When changing an event topic or payload:

1. Update the contract emit and its contract tests.
2. Update `apps/indexer/src/decode.ts` (topics, payload layout, projection
   fields) and the contract-name dispatch.
3. Regenerate the fixtures:
   ```bash
   pnpm contracts:fixtures
   ```
4. Update `apps/indexer/src/decode.fixtures.test.ts` expectations for the
   changed event; add a fixture/generator case for any new event type or
   payload shape.
5. Run `pnpm contracts:test`, `pnpm contracts:fixtures:check` and
   `pnpm --filter @wpay/indexer test`.

CI runs the fixture check in the contracts job and the fixture-consuming
decoder tests in the JavaScript job. Contract-side topic/data drift fails the
fixture check; a regenerated fixture with a stale decoder fails the decoder
tests. See [docs/CONTRACTS.md](docs/CONTRACTS.md#events) and
[docs/INDEXER.md](docs/INDEXER.md#event-fixtures-and-drift-checks).

## Where to start

Scoped tasks with background, files, acceptance criteria and testing commands
are in [docs/CONTRIBUTOR_ISSUES.md](docs/CONTRIBUTOR_ISSUES.md). Open a
contributor-task issue before starting so the scope is visible; do not create
labels, approvals or deployment evidence that do not exist.

## Review

Two approvals are expected for contract, payment-flow and infrastructure
changes through branch protection where configured. Security-relevant changes
should reference the threat model. A single-maintainer checkout may not enforce
this automatically; the pull request must state what was actually reviewed.
