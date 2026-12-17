"use client";

import { useCallback } from "react";
import type { WPayApi } from "@wpay/sdk/api";
import type { AdminMerchant } from "../lib/types";
import { Badge, Button, Card, EmptyState, PaginationControls, statusTone } from "@wpay/ui";
import { usePagination } from "@wpay/hooks";
import { TableRegion } from "../components/TableRegion";

export default function Merchants({
  api,
  onStatus,
  refreshKey = 0,
}: {
  api: WPayApi;
  onStatus: (id: string, action: "approve" | "suspend") => Promise<void>;
  refreshKey?: number;
}): React.ReactElement {
  const fetchPage = useCallback(
    (query: { cursor?: string; limit: number }) => api.admin.merchants.list(query),
    [api],
  );
  const page = usePagination<AdminMerchant>(fetchPage, [api, refreshKey], { limit: 20 });

  return (
    <Card title="Merchants">
      {page.loading && page.items.length === 0 ? (
        <p className="wp-muted" role="status">
          Loading merchants…
        </p>
      ) : page.items.length === 0 ? (
        <EmptyState title="No merchants" description="Merchants appear after registration." />
      ) : (
        <TableRegion label="Merchants table" caption="Registered merchants on this platform">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Status</th>
              <th scope="col">Fee</th>
              <th scope="col">Registry id</th>
              <th scope="col">Created</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {page.items.map((merchant) => (
              <tr key={merchant.id}>
                <td>
                  <div>{merchant.name}</div>
                  <div className="wp-mono">
                    {merchant.ownerAddress ? `${merchant.ownerAddress.slice(0, 10)}…` : "—"}
                  </div>
                </td>
                <td>
                  <Badge tone={statusTone(merchant.status)}>{merchant.status}</Badge>
                </td>
                <td>{merchant.feeBps} bps</td>
                <td className="wp-mono">{merchant.registryId ?? "—"}</td>
                <td>{new Date(merchant.createdAt).toLocaleDateString()}</td>
                <td>
                  {merchant.status === "PENDING" || merchant.status === "SUSPENDED" ? (
                    <Button small onClick={() => void onStatus(merchant.id, "approve")}>
                      Approve
                    </Button>
                  ) : merchant.status === "ACTIVE" ? (
                    <Button
                      small
                      variant="secondary"
                      onClick={() => {
                        if (
                          window.confirm(
                            `Suspend ${merchant.name}? They can no longer receive payments.`,
                          )
                        ) {
                          void onStatus(merchant.id, "suspend");
                        }
                      }}
                    >
                      Suspend
                    </Button>
                  ) : null}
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
