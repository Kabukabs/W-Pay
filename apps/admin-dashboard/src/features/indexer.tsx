"use client";

import { useCallback, useEffect } from "react";
import type { WPayApi } from "@wpay/sdk/api";
import type { IndexerFailure, IndexerStatus } from "../lib/types";
import { Alert, Button, Card, EmptyState, PaginationControls, Stat } from "@wpay/ui";
import { usePagination } from "@wpay/hooks";
import { usePanelState } from "@wpay/hooks/tabs";
import { TableRegion } from "../components/TableRegion";

export default function IndexerPanel({ api }: { api: WPayApi }): React.ReactElement {
  const [status, setStatus] = usePanelState<IndexerStatus | null>("a:indexer:status", null);
  const [error, setError] = usePanelState<string | null>("a:indexer:error", null);

  const loadStatus = useCallback(async () => {
    setError(null);
    try {
      setStatus(await api.raw<IndexerStatus>("GET", "/v1/admin/indexer/status"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "failed to load indexer status");
    }
  }, [api, setStatus, setError]);

  const fetchFailures = useCallback(
    (query: { cursor?: string; limit: number }) => api.admin.indexerFailures.list(query),
    [api],
  );
  const failures = usePagination<IndexerFailure>(fetchFailures, [api], { limit: 20 });

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);
  // usePagination performs its own first-page request on mount.

  async function resolve(id: string): Promise<void> {
    setError(null);
    try {
      await api.admin.indexerFailures.resolve(id);
      failures.refresh();
      await loadStatus();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not resolve failure");
    }
  }

  return (
    <div className="wp-stack">
      <Card
        title="Indexer status"
        description="Contract checkpoints and unresolved event failures."
      >
        <div className="wp-row" style={{ marginBottom: 12 }}>
          <Button
            small
            variant="secondary"
            onClick={() => {
              void loadStatus();
              failures.refresh();
            }}
          >
            Refresh
          </Button>
        </div>
        {error ? <Alert tone="error">{error}</Alert> : null}
        <div className="admin-grid">
          <Stat label="Unresolved failures" value={status?.unresolvedFailures ?? "…"} />
          <Stat label="Tracked contracts" value={status?.checkpoints.length ?? "…"} />
        </div>
        {status && status.checkpoints.length > 0 ? (
          <div style={{ marginTop: 16 }}>
            <TableRegion label="Indexer checkpoints table" caption="Indexer checkpoints by contract">
              <thead>
                <tr>
                  <th scope="col">Contract</th>
                  <th scope="col">Last ledger</th>
                  <th scope="col">Updated</th>
                </tr>
              </thead>
              <tbody>
                {status.checkpoints.map((checkpoint) => (
                  <tr key={checkpoint.contractId}>
                    <td className="wp-mono">{checkpoint.contractId.slice(0, 14)}…</td>
                    <td>{checkpoint.lastLedger}</td>
                    <td>{new Date(checkpoint.updatedAt).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </TableRegion>
          </div>
        ) : (
          <EmptyState
            title="No checkpoints"
            description="The indexer writes one per contract after each batch."
          />
        )}
      </Card>

      <Card title="Unresolved events">
        {failures.loading && failures.items.length === 0 ? (
          <p className="wp-muted" role="status">
            Loading indexer failures…
          </p>
        ) : failures.items.length === 0 ? (
          <EmptyState title="No failures" description="All observed events were ingested." />
        ) : (
          <TableRegion label="Unresolved events table" caption="Unresolved indexer event failures">
            <thead>
              <tr>
                <th scope="col">Contract</th>
                <th scope="col">Ledger</th>
                <th scope="col">Kind</th>
                <th scope="col">Reason</th>
                <th scope="col">Attempts</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {failures.items.map((failure) => (
                <tr key={failure.id}>
                  <td className="wp-mono">{failure.contractId.slice(0, 10)}…</td>
                  <td>{failure.ledger}</td>
                  <td>{failure.kind}</td>
                  <td>{failure.reason}</td>
                  <td>{failure.attempts}</td>
                  <td>
                    <Button small variant="secondary" onClick={() => void resolve(failure.id)}>
                      Mark resolved
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </TableRegion>
        )}
        <PaginationControls
          itemCount={failures.items.length}
          hasMore={failures.hasMore}
          loading={failures.loading}
          loadingMore={failures.loadingMore}
          error={failures.items.length > 0 || failures.loaded ? failures.error : null}
          onLoadMore={failures.loadMore}
          onRetry={failures.retry}
          onRefresh={failures.refresh}
        />
      </Card>
    </div>
  );
}
