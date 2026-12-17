"use client";

import { useCallback, useState } from "react";
import type { WPayApi } from "@wpay/sdk/api";
import type { InvoiceRecord, MerchantRecord } from "@wpay/types";
import {
  Alert,
  AssetSummary,
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  PaginationControls,
  statusTone,
} from "@wpay/ui";
import { usePagination } from "@wpay/hooks";
import { useAssetCatalogue, formatAssetAmount, type AssetCatalogue } from "@wpay/hooks/assets";
import { usePanelState } from "@wpay/hooks/tabs";
import { checkoutBase } from "../lib/checkout";
import { TableRegion } from "../components/TableRegion";

export default function Invoices({
  api,
  merchant,
  assets,
}: {
  api: WPayApi;
  merchant: MerchantRecord;
  assets?: AssetCatalogue;
}): React.ReactElement {
  const fallbackAssets = useAssetCatalogue(api);
  const catalogue = assets ?? fallbackAssets;
  const [amount, setAmount] = usePanelState(`m:${merchant.id}:invoices:amount`, "");
  const [memo, setMemo] = usePanelState(`m:${merchant.id}:invoices:memo`, "");
  const [token, setToken] = usePanelState(`m:${merchant.id}:invoices:token`, "");
  const [days, setDays] = usePanelState(`m:${merchant.id}:invoices:days`, "7");
  const [busy, setBusy] = useState(false);
  const [error, setError] = usePanelState<string | null>(`m:${merchant.id}:invoices:error`, null);
  const [created, setCreated] = usePanelState<InvoiceRecord | null>(
    `m:${merchant.id}:invoices:created`,
    null,
  );

  const fetchPage = useCallback(
    (query: { cursor?: string; limit: number }) =>
      api.invoices.list({ merchantId: merchant.id, ...query }),
    [api, merchant.id],
  );
  const page = usePagination<InvoiceRecord>(fetchPage, [api, merchant.id], { limit: 20 });

  async function create(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const invoice = await api.invoices.create({
        merchantId: merchant.id,
        token,
        amount,
        memo: memo || undefined,
        dueAt: new Date(Date.now() + Number(days) * 86_400_000),
      });
      setCreated(invoice);
      setAmount("");
      setMemo("");
      page.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not create invoice");
    } finally {
      setBusy(false);
    }
  }

  async function cancel(id: string): Promise<void> {
    if (!window.confirm("Cancel this invoice? The payment link will stop accepting payments.")) {
      return;
    }
    try {
      await api.invoices.cancel(id);
      page.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not cancel invoice");
    }
  }

  const checkoutUrl = created
    ? `${checkoutBase()}/?invoice=${encodeURIComponent(created.number)}`
    : null;

  return (
    <div className="wp-stack">
      <Card title="Create invoice">
        <form onSubmit={create} className="wp-stack">
          <div className="wp-grid">
            <Field label="Amount (stroops)">
              <Input value={amount} onChange={setAmount} placeholder="10000000" required />
            </Field>
            <Field label="Asset contract">
              <Input
                value={token}
                onChange={setToken}
                placeholder="C… token contract id"
                required
              />
            </Field>
            <Field label="Due in (days)">
              <Input value={days} onChange={setDays} type="number" min="1" max="365" />
            </Field>
          </div>
          <Field label="Memo">
            <Input value={memo} onChange={setMemo} placeholder="PO number or description" />
          </Field>
          {error ? <Alert tone="error">{error}</Alert> : null}
          {created ? (
            <Alert tone="success">
              Invoice {created.number} created.{" "}
              {checkoutUrl ? <a href={checkoutUrl}>Open checkout</a> : null}
            </Alert>
          ) : null}
          <Button type="submit" loading={busy}>
            Create invoice
          </Button>
        </form>
      </Card>

      <Card title="Invoices">
        {page.loading && page.items.length === 0 ? (
          <p className="wp-muted" role="status">
            Loading invoices…
          </p>
        ) : page.items.length === 0 ? (
          <EmptyState title="No invoices yet" />
        ) : (
          <TableRegion label="Invoices table" caption="Invoices issued by this merchant">
            <thead>
              <tr>
                <th scope="col">Number</th>
                <th scope="col">Amount</th>
                <th scope="col">Asset</th>
                <th scope="col">Due</th>
                <th scope="col">Status</th>
                <th scope="col">Transaction</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {page.items.map((invoice) => {
                const asset = catalogue.resolve(invoice.token ?? "");
                return (
                  <tr key={invoice.id}>
                    <td className="wp-mono">{invoice.number}</td>
                    <td>{formatAssetAmount(invoice.amount, asset)}</td>
                    <td>
                      <AssetSummary asset={asset} />
                    </td>
                    <td>{new Date(invoice.dueAt).toLocaleDateString()}</td>
                    <td>
                      <Badge tone={statusTone(invoice.status)}>{invoice.status}</Badge>
                    </td>
                    <td className="wp-mono">
                      {invoice.txHash ? `${invoice.txHash.slice(0, 10)}…` : "—"}
                    </td>
                    <td>
                      {invoice.status === "OPEN" ? (
                        <Button small variant="secondary" onClick={() => void cancel(invoice.id)}>
                          Cancel
                        </Button>
                      ) : null}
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
    </div>
  );
}
