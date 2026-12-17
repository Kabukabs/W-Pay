"use client";

import { useEffect } from "react";
import type { AnalyticsOverview, WPayApi } from "@wpay/sdk/api";
import { Alert, Card, EmptyState, Stat } from "@wpay/ui";
import { formatAmount } from "@wpay/hooks/format";
import { usePanelState } from "@wpay/hooks/tabs";

export default function Overview({ api, merchantId }: { api: WPayApi; merchantId: string }): React.ReactElement {
  const [data, setData] = usePanelState<AnalyticsOverview | null>(`m:${merchantId}:overview:data`, null);
  const [error, setError] = usePanelState<string | null>(`m:${merchantId}:overview:error`, null);

  useEffect(() => {
    api.analytics
      .overview(merchantId)
      .then(setData)
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "failed"));
  }, [api, merchantId]);

  if (error) return <Alert tone="error">{error}</Alert>;
  if (!data) return <Card title="Loading analytics…">Fetching the last 30 days.</Card>;

  return (
    <div className="wp-stack">
      <div className="dash-grid">
        <Stat label="Gross volume (30d)" value={formatAmount(data.grossVolume)} />
        <Stat label="Fees paid" value={formatAmount(data.feesPaid)} />
        <Stat label="Refunded" value={formatAmount(data.refundedVolume)} />
        <Stat label="Payments" value={data.paymentCount} hint={`${data.settledCount} settled`} />
        <Stat label="Average payment" value={formatAmount(data.averagePayment)} />
        <Stat label="Pending refunds" value={data.pendingRefunds} />
      </div>
      <Card title="Daily volume" description="Settled payments in the last 30 days.">
        {data.daily.length === 0 ? (
          <EmptyState title="No settled payments yet" />
        ) : (
          <table className="wp-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Volume</th>
                <th>Payments</th>
              </tr>
            </thead>
            <tbody>
              {data.daily.map((entry) => (
                <tr key={entry.date}>
                  <td>{entry.date}</td>
                  <td>{formatAmount(entry.volume)}</td>
                  <td>{entry.count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}

