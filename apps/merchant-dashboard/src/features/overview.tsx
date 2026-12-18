"use client";

import { useEffect } from "react";
import type { AnalyticsOverview, WPayApi } from "@wpay/sdk/api";
import type { AssetRecord } from "@wpay/types";
import { Alert, Card, EmptyState, Stat } from "@wpay/ui";
import { formatAmount } from "@wpay/hooks/format";
import { usePanelState } from "@wpay/hooks/tabs";
import { TableRegion } from "../components/TableRegion";

export default function Overview({ api, merchantId }: { api: WPayApi; merchantId: string }): React.ReactElement {
  const [data, setData] = usePanelState<AnalyticsOverview | null>(`m:${merchantId}:overview:data`, null);
  const [assets, setAssets] = usePanelState<AssetRecord[]>(`m:${merchantId}:overview:assets`, []);
  const [error, setError] = usePanelState<string | null>(`m:${merchantId}:overview:error`, null);

  useEffect(() => {
    Promise.all([
      api.analytics.overview(merchantId),
      api.assets.list().catch(() => null),
    ])
      .then(([overview, catalogue]) => {
        setData(overview);
        setAssets(catalogue?.items ?? []);
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "failed"));
  }, [api, merchantId, setAssets, setData, setError]);

  const assetFor = (tokenId: string) =>
    assets.find((asset) => asset.token === tokenId || asset.contractId === tokenId);

  if (error) return <Alert tone="error">{error}</Alert>;
  if (!data) return <Card title="Loading analytics…">Fetching the last 30 days.</Card>;

  return (
    <div className="wp-stack">
      {data.byToken.length === 0 ? (
        <EmptyState
          title="No payment activity yet"
          description="Per-token analytics appear once payments are created."
        />
      ) : (
        data.byToken.map((entry) => {
          const asset = assetFor(entry.token);
          const decimals = asset?.decimals ?? 7;
          return (
            <Card
              key={entry.token}
              title={asset?.label ?? entry.token}
              description={`Per-token totals for ${entry.token} in the last 30 days.`}
            >
              <div className="dash-grid">
                <Stat
                  label="Gross volume (30d)"
                  value={formatAmount(entry.grossVolume, decimals)}
                />
                <Stat label="Fees paid" value={formatAmount(entry.feesPaid, decimals)} />
                <Stat label="Refunded" value={formatAmount(entry.refundedVolume, decimals)} />
                <Stat
                  label="Payments"
                  value={entry.paymentCount}
                  hint={`${entry.settledCount} settled`}
                />
                <Stat
                  label="Average payment"
                  value={formatAmount(entry.averagePayment, decimals)}
                />
                <Stat label="Pending refunds" value={entry.pendingRefunds} />
              </div>
              {entry.daily.length === 0 ? (
                <EmptyState title="No settled payments yet" />
              ) : (
                <TableRegion
                  label={`${asset?.label ?? entry.token} daily volume table`}
                  caption={`Daily settled ${asset?.label ?? entry.token} volume`}
                >
                  <thead>
                    <tr>
                      <th scope="col">Date</th>
                      <th scope="col">Volume ({asset?.code ?? "base units"})</th>
                      <th scope="col">Payments</th>
                    </tr>
                  </thead>
                  <tbody>
                    {entry.daily.map((day) => (
                      <tr key={day.date}>
                        <td>{day.date}</td>
                        <td>{formatAmount(day.volume, decimals)}</td>
                        <td>{day.count}</td>
                      </tr>
                    ))}
                  </tbody>
                </TableRegion>
              )}
            </Card>
          );
        })
      )}
      <p className="wp-muted">Pending refunds across all assets: {data.pendingRefunds}</p>
    </div>
  );
}

