# Data retention and cleanup

The maintenance endpoint and resident worker run the same retention pass after
delivery, indexing, and settlement work. A pass handles at most
`RETENTION_BATCH_SIZE` rows per batch and `RETENTION_MAX_BATCHES_PER_RUN`
batches per table; unfinished work is reported as `remaining` and picked up on a
later pass. Deletes recheck their eligibility predicates, so rows that become
active during a pass are preserved.

## Default windows

Retention windows are measured from the listed terminal timestamp. The
configured number of days is an additional retention period after expiry or
completion, not the credential's active lifetime.

| Data | Default | Eligibility |
| --- | ---: | --- |
| Wallet nonces | 1 day after `expiresAt` | Expired challenges only |
| Idempotency keys | 1 day after `expiresAt` | Expired keys only; the payment API rejects/reclaims an expired key before cleanup runs |
| Refresh tokens | 30 days after the family's latest expiry | A whole family is removed only after every token has expired beyond the window |
| Delivered webhook deliveries | 90 days after `deliveredAt` | `DELIVERED` rows only |
| Failed webhook deliveries | 365 days after the last failed attempt | Terminal `FAILED` rows only; pending/retryable deliveries are never pruned |
| Read notifications | 180 days after `readAt` | Read rows only; unread notifications are preserved |
| Resolved indexer failures | 90 days after `resolvedAt` | Resolved failures only; unresolved dead letters remain available for operators |
| Hot indexed events | 365 days after `processedAt` | Moved, with payload and identity intact, into `IndexedEventArchive` |

Archived indexed events are retained in PostgreSQL without an automatic expiry.
The archive has the same unique event identity as the hot table. Ingestion takes
an event-scoped advisory lock and checks the archive before applying a replay,
so replay skips archived events instead of applying them twice. Indexer
consistency and merchant reconciliation include both hot and archived events.
Before removing archived rows from PostgreSQL, operators must export and verify
an immutable cold copy and ensure the replay/deduplication index remains
available. No archive purge is enabled by this service.

`AuditLog` is append-only and is not automatically deleted. The default policy is
indefinite retention. The service owner must establish the applicable
jurisdictional retention period, immutable export destination, access controls,
and legal-hold procedure before changing that policy; a cleanup pass must never
silently erase audit evidence.

## Operation

Set `RETENTION_DRY_RUN=1` first. The maintenance result's `retention.steps`
reports candidate (`scanned`), deleted or archived rows, remaining candidates,
dry-run `wouldDelete`/`wouldArchive` counts, batch limits, and per-table errors;
the same counts are emitted in the
`retention` application log. A cleanup error marks maintenance degraded and
returns `502 MAINTENANCE_DEGRADED`, while independent cleanup steps continue.
After reviewing counts and database backups, set `RETENTION_DRY_RUN=0` to
enable deletion/archive. Defaults cap work at 1,000 rows per table per pass;
the maintenance schedule or worker resumes outstanding batches.

The migration `20261220000000_data_retention_archives` creates the cold event
archive and supporting cleanup indexes. Apply migrations and deploy the updated
API and indexer workers to every instance while dry-run remains enabled. Drain
old indexer workers before enabling archival; older versions do not check the
archive when replaying events.
