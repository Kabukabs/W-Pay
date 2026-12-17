"use client";

import { useCallback } from "react";
import type { WPayApi } from "@wpay/sdk/api";
import type { PaymentRecord } from "@wpay/types";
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

export default function Payments({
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
      api.payments.list({ merchantId, ...query }),
    [api, merchantId],
  );
  const page = usePagination<PaymentRecord>(fetchPage, [api, merchantId], { limit: 20 });

  return (
    <Card title="Payments">
      {page.loading && page.items.length === 0 ? (
        <p className="wp-muted" role="status">
          Loading payments…
        </p>
      ) : page.items.length === 0 ? (
        <EmptyState
          title="No payments yet"
          description="Payments appear here as soon as they are created."
        />
      ) : (
        <TableRegion label="Payments table" caption="Payments received by this merchant">
          <thead>
            <tr>
              <th scope="col">Created</th>
              <th scope="col">Amount</th>
              <th scope="col">Asset</th>
              <th scope="col">Fee</th>
              <th scope="col">Refunded</th>
              <th scope="col">Status</th>
              <th scope="col">Payer</th>
            </tr>
          </thead>
          <tbody>
            {page.items.map((payment) => {
              const asset = catalogue.resolve(payment.token ?? "");
              return (
                <tr key={payment.id}>
                  <td>{new Date(payment.createdAt).toLocaleString()}</td>
                  <td>{formatAssetAmount(payment.amount, asset)}</td>
                  <td>
                    <AssetSummary asset={asset} />
                  </td>
                  <td>{formatAssetAmount(payment.fee, asset)}</td>
                  <td>{formatAssetAmount(payment.refunded, asset)}</td>
                  <td>
                    <Badge tone={statusTone(payment.status)}>{payment.status}</Badge>
                  </td>
                  <td className="wp-mono">
                    {payment.payerAddress ? `${payment.payerAddress.slice(0, 8)}…` : "—"}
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
        error={page.items.length > 0 ? page.error : page.loaded ? page.error : null}
        onLoadMore={page.loadMore}
        onRetry={page.retry}
        onRefresh={page.refresh}
      />
    </Card>
  );
}
