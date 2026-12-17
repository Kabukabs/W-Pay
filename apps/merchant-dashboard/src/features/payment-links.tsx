"use client";

import { useCallback, useState } from "react";
import type { WPayApi } from "@wpay/sdk/api";
import type { MerchantRecord, PaymentLinkRecord } from "@wpay/types";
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
} from "@wpay/ui";
import { usePagination } from "@wpay/hooks";
import { useAssetCatalogue, formatAssetAmount, type AssetCatalogue } from "@wpay/hooks/assets";
import { usePanelState } from "@wpay/hooks/tabs";
import { checkoutBase } from "../lib/checkout";
import { TableRegion } from "../components/TableRegion";

export default function PaymentLinks({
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
  const [amount, setAmount] = usePanelState(`m:${merchant.id}:links:amount`, "");
  const [token, setToken] = usePanelState(`m:${merchant.id}:links:token`, "");
  const [description, setDescription] = usePanelState(`m:${merchant.id}:links:description`, "");
  const [days, setDays] = usePanelState(`m:${merchant.id}:links:days`, "");
  const [maxUses, setMaxUses] = usePanelState(`m:${merchant.id}:links:maxUses`, "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = usePanelState<string | null>(`m:${merchant.id}:links:error`, null);
  const [notice, setNotice] = usePanelState<string | null>(`m:${merchant.id}:links:notice`, null);

  const fetchPage = useCallback(
    (query: { cursor?: string; limit: number }) =>
      api.paymentLinks.list({ merchantId: merchant.id, ...query }),
    [api, merchant.id],
  );
  const page = usePagination<PaymentLinkRecord>(fetchPage, [api, merchant.id], { limit: 20 });

  function linkUrl(slug: string): string {
    return `${checkoutBase()}/?link=${encodeURIComponent(slug)}`;
  }

  async function create(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const created = await api.paymentLinks.create({
        merchantId: merchant.id,
        token,
        amount,
        description: description || undefined,
        expiresAt: days ? new Date(Date.now() + Number(days) * 86_400_000) : undefined,
        maxUses: maxUses ? Number(maxUses) : undefined,
      });
      setNotice(`Payment link created: ${linkUrl(created.slug)}`);
      setAmount("");
      setDescription("");
      setDays("");
      setMaxUses("");
      page.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not create payment link");
    } finally {
      setBusy(false);
    }
  }

  async function toggle(link: PaymentLinkRecord): Promise<void> {
    setError(null);
    try {
      await api.paymentLinks.update(link.id, { active: !link.active });
      page.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not update payment link");
    }
  }

  async function copy(slug: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(linkUrl(slug));
      setNotice("Checkout link copied to the clipboard.");
    } catch {
      setError("Could not copy the link; select it manually.");
    }
  }

  function status(link: PaymentLinkRecord): string {
    if (!link.active) return "PAUSED";
    if (link.expiresAt && new Date(link.expiresAt).getTime() <= Date.now()) return "EXPIRED";
    if (link.maxUses !== null && link.uses >= link.maxUses) return "EXHAUSTED";
    return "ACTIVE";
  }

  return (
    <div className="wp-stack">
      <Card
        title="Create payment link"
        description="A reusable checkout URL. Every payer gets their own invoice and signs their own Stellar transaction."
      >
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
            <Field label="Expires in (days)" hint="Optional">
              <Input value={days} onChange={setDays} type="number" min="1" max="365" />
            </Field>
            <Field label="Maximum payments" hint="Optional">
              <Input value={maxUses} onChange={setMaxUses} type="number" min="1" />
            </Field>
          </div>
          <Field label="Description" hint="Shown on the checkout page">
            <Input
              value={description}
              onChange={setDescription}
              placeholder="Coffee subscription"
            />
          </Field>
          {error ? <Alert tone="error">{error}</Alert> : null}
          {notice ? <Alert tone="success">{notice}</Alert> : null}
          <Button type="submit" loading={busy}>
            Create payment link
          </Button>
        </form>
      </Card>

      <Card title="Payment links">
        {page.loading && page.items.length === 0 ? (
          <p className="wp-muted" role="status">
            Loading payment links…
          </p>
        ) : page.items.length === 0 ? (
          <EmptyState title="No payment links yet" />
        ) : (
          <TableRegion label="Payment links table" caption="Reusable payment links for this merchant">
            <thead>
              <tr>
                <th scope="col">Link</th>
                <th scope="col">Amount</th>
                <th scope="col">Asset</th>
                <th scope="col">Uses</th>
                <th scope="col">Expires</th>
                <th scope="col">Status</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {page.items.map((link) => {
                const asset = catalogue.resolve(link.token ?? "");
                const state = status(link);
                return (
                  <tr key={link.id}>
                    <td className="wp-mono">{link.slug}</td>
                    <td>{formatAssetAmount(link.amount, asset)}</td>
                    <td>
                      <AssetSummary asset={asset} />
                    </td>
                    <td>
                      {link.uses}
                      {link.maxUses !== null ? ` / ${link.maxUses}` : ""}
                    </td>
                    <td>
                      {link.expiresAt ? new Date(link.expiresAt).toLocaleDateString() : "—"}
                    </td>
                    <td>
                      <Badge tone={state === "ACTIVE" ? "success" : "neutral"}>{state}</Badge>
                    </td>
                    <td>
                      <div className="wp-row">
                        <Button small variant="secondary" onClick={() => void copy(link.slug)}>
                          Copy link
                        </Button>
                        <a href={linkUrl(link.slug)} target="_blank" rel="noreferrer noopener">
                          Open
                        </a>
                        <Button small variant="secondary" onClick={() => void toggle(link)}>
                          {link.active ? "Pause" : "Activate"}
                        </Button>
                      </div>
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
