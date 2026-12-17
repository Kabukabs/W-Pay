"use client";

import { useCallback } from "react";
import type { WPayApi } from "@wpay/sdk/api";
import type { AuditLog } from "../lib/types";
import { Button, Card, EmptyState, Input, PaginationControls } from "@wpay/ui";
import { usePagination } from "@wpay/hooks";
import { usePanelState } from "@wpay/hooks/tabs";
import { TableRegion } from "../components/TableRegion";

export default function AuditLogs({ api }: { api: WPayApi }): React.ReactElement {
  const [action, setAction] = usePanelState("a:audit:action", "");

  const fetchPage = useCallback(
    (query: { cursor?: string; limit: number }) =>
      api.admin.auditLogs.list({ action: action || undefined, ...query }),
    [api, action],
  );
  const page = usePagination<AuditLog>(fetchPage, [api, action], { limit: 20 });

  return (
    <Card
      title="Audit log"
      description="Append-only record of administrative and money-moving actions."
    >
      <div className="wp-row" style={{ marginBottom: 12 }}>
        <Input
          value={action}
          onChange={setAction}
          placeholder="Filter by action"
          ariaLabel="Filter by action"
        />
        <Button small variant="secondary" onClick={page.refresh}>
          Refresh
        </Button>
      </div>
      {page.loading && page.items.length === 0 ? (
        <p className="wp-muted" role="status">
          Loading audit logs…
        </p>
      ) : page.items.length === 0 ? (
        <EmptyState title="No audit entries" />
      ) : (
        <TableRegion label="Audit log table" caption="Administrative audit log entries">
          <thead>
            <tr>
              <th scope="col">When</th>
              <th scope="col">Action</th>
              <th scope="col">Entity</th>
              <th scope="col">Actor</th>
              <th scope="col">Metadata</th>
            </tr>
          </thead>
          <tbody>
            {page.items.map((entry) => (
              <tr key={entry.id}>
                <td>{new Date(entry.createdAt).toLocaleString()}</td>
                <td className="wp-mono">{entry.action}</td>
                <td>
                  {entry.entity}
                  {entry.entityId ? (
                    <div className="wp-mono">{entry.entityId.slice(0, 10)}…</div>
                  ) : null}
                </td>
                <td className="wp-mono">
                  {entry.actorAddress
                    ? `${entry.actorAddress.slice(0, 8)}…`
                    : entry.actorId ?? "system"}
                </td>
                <td className="wp-mono" style={{ maxWidth: 320, overflowWrap: "anywhere" }}>
                  {entry.metadata ? JSON.stringify(entry.metadata) : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </TableRegion>
      )}
      <PaginationControls
        itemCount={page.items.length}
        hasMore={page.hasMore}
        loading={page.loading}
        loadingMore={page.loadingMore}
        error={page.items.length > 0 || page.loaded ? page.error : null}
        onLoadMore={page.loadMore}
        onRetry={page.retry}
        onRefresh={page.refresh}
      />
    </Card>
  );
}
