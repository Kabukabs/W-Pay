"use client";

import { useEffect } from "react";
import type { WPayApi } from "@wpay/sdk/api";
import type { PaymentRecord } from "@wpay/types";
import { Alert, Badge, Card, EmptyState, statusTone } from "@wpay/ui";
import { formatAmount } from "@wpay/hooks/format";
import { usePanelState } from "@wpay/hooks/tabs";

export default function Payments({
  api,
  merchantId,
}: {
  api: WPayApi;
  merchantId: string;
}): React.ReactElement {
  const [items, setItems] = usePanelState<PaymentRecord[]>(`m:${merchantId}:payments:items`, []);
  const [error, setError] = usePanelState<string | null>(`m:${merchantId}:payments:error`, null);

  useEffect(() => {
    api.payments
      .list({ merchantId, limit: 50 })
      .then((page) => setItems(page.items))
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "failed"));
  }, [api, merchantId]);

  if (error) return <Alert tone="error">{error}</Alert>;
  return (
    <Card title="Payments">
      {items.length === 0 ? (
        <EmptyState title="No payments yet" description="Payments appear here as soon as they are created." />
      ) : (
        <table className="wp-table">
          <thead>
            <tr>
              <th>Created</th>
              <th>Amount</th>
              <th>Fee</th>
              <th>Refunded</th>
              <th>Status</th>
              <th>Payer</th>
            </tr>
          </thead>
          <tbody>
            {items.map((payment) => (
              <tr key={payment.id}>
                <td>{new Date(payment.createdAt).toLocaleString()}</td>
                <td>{formatAmount(payment.amount)}</td>
                <td>{formatAmount(payment.fee)}</td>
                <td>{formatAmount(payment.refunded)}</td>
                <td>
                  <Badge tone={statusTone(payment.status)}>{payment.status}</Badge>
                </td>
                <td className="wp-mono">{payment.payerAddress.slice(0, 8)}…</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}

