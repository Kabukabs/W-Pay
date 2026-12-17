"use client";

import { useCallback } from "react";
import type { WPayApi } from "@wpay/sdk/api";
import {
  AssetSummary,
  Badge,
  Card,
  EmptyState,
  PaginationControls,
  statusTone,
} from "@wpay/ui";
import { usePagination } from "@wpay/hooks";
import { useAssetCatalogue, formatAssetAmount, type AssetCatalogue } from "@wpay/hooks/assets";
import { TableRegion } from "../components/TableRegion";

interface SettlementRow {
  id: string;
  token: string;
  periodStart: string;
  periodEnd: string;
  status: string;
  total: string;
}

export default function Settlements({
  api,
  merchantId,
  assets,
}: {
  api: WPayApi;
  merchantId: string;
  assets?: AssetCatalogue;
}): React.ReactElement {
  const fallbackAssets = useAssetCatalogue(api);
  const catalogue = assets ?? fallbackAssets;
  const fetchPage = useCallback(
    (query: { cursor?: string; limit: number }) =>
      api.settlements.list({ merchantId, ...query }),
    [api, merchantId],
  );
  const page = usePagination<SettlementRow>(fetchPage, [api, merchantId], { limit: 20 });

  return (
    <Card
      title="Settlement batches"
      description="On-chain settlement windows that include this merchant. Operators open, close and execute them."
    >
      {page.loading && page.items.length === 0 ? (
        <p className="wp-muted" role="status">
          Loading settlements…
        </p>
      ) : page.items.length === 0 ? (
        <EmptyState
          title="No settlement batches"
          description="Batches created by the platform operator appear here."
        />
      ) : (
        <TableRegion label="Settlement batches table" caption="Settlement batches for this merchant">
          <thead>
            <tr>
              <th scope="col">Token</th>
              <th scope="col">Period</th>
              <th scope="col">Total</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {page.items.map((entry) => {
              const asset = catalogue.resolve(entry.token ?? "");
              return (
                <tr key={entry.id}>
                  <td>
                    <AssetSummary asset={asset} />
                  </td>
                  <td>
                    {new Date(entry.periodStart).toLocaleDateString()} –{" "}
                    {new Date(entry.periodEnd).toLocaleDateString()}
                  </td>
                  <td>{formatAssetAmount(entry.total, asset)}</td>
                  <td>
                    <Badge tone={statusTone(entry.status)}>{entry.status}</Badge>
                  </td>
                </tr>
              );
            })}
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
