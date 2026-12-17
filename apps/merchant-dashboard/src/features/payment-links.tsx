"use client";

import { useCallback, useEffect, useState } from "react";
import type { WPayApi } from "@wpay/sdk/api";
import type { MerchantRecord, PaymentLinkRecord } from "@wpay/types";
import { Alert, Badge, Button, Card, EmptyState, Field, Input } from "@wpay/ui";
import { formatAmount } from "@wpay/hooks/format";
import { usePanelState } from "@wpay/hooks/tabs";
import { TableRegion } from "../components/TableRegion";
import {
  paymentLinkCheckoutUrl,
  resolveCheckoutBase,
  type CheckoutBaseResolution,
} from "../lib/checkout";

export default function PaymentLinks({
  api,
  merchant,
  checkout,
}: {
  api: WPayApi;
  merchant: MerchantRecord;
  checkout?: CheckoutBaseResolution;
}): React.ReactElement {
  const checkoutResolution = checkout ?? resolveCheckoutBase();
  const [items, setItems] = usePanelState<PaymentLinkRecord[]>(`m:${merchant.id}:links:items`, []);
  const [amount, setAmount] = usePanelState(`m:${merchant.id}:links:amount`, "");
  const [token, setToken] = usePanelState(`m:${merchant.id}:links:token`, "");
  const [description, setDescription] = usePanelState(`m:${merchant.id}:links:description`, "");
  const [days, setDays] = usePanelState(`m:${merchant.id}:links:days`, "");
  const [maxUses, setMaxUses] = usePanelState(`m:${merchant.id}:links:maxUses`, "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = usePanelState<string | null>(`m:${merchant.id}:links:error`, null);
  const [notice, setNotice] = usePanelState<string | null>(`m:${merchant.id}:links:notice`, null);

  const reload = useCallback(
    () =>
      api.paymentLinks
        .list({ merchantId: merchant.id, limit: 50 })
        .then((page) => setItems(page.items))
        .catch((cause: unknown) =>
          setError(cause instanceof Error ? cause.message : "could not load payment links"),
        ),
    [api, merchant.id],
  );

  useEffect(() => {
    void reload();
  }, [reload]);

  function linkUrl(slug: string): string | null {
    return paymentLinkCheckoutUrl(checkoutResolution, slug);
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
      const url = linkUrl(created.slug);
      setNotice(
        url
          ? `Payment link created: ${url}`
          : `Payment link ${created.slug} created. Checkout link is unavailable until the checkout URL is configured.`,
      );
      setAmount("");
      setDescription("");
      setDays("");
      setMaxUses("");
      await reload();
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
      await reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not update payment link");
    }
  }

  async function copy(slug: string): Promise<void> {
    const url = linkUrl(slug);
    if (!url) {
      setNotice(null);
      setError(checkoutResolution.error ?? "Checkout link is unavailable.");
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      setError(null);
      setNotice("Checkout link copied to the clipboard.");
    } catch {
      setNotice(null);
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
        {checkoutResolution.error ? (
          <Alert tone="error">{checkoutResolution.error}</Alert>
        ) : null}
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
        {items.length === 0 ? (
          <EmptyState title="No payment links yet" />
        ) : (
          <TableRegion label="Payment links table" caption="Merchant payment links">
            <thead>
              <tr>
                <th scope="col">Link</th>
                <th scope="col">Amount</th>
                <th scope="col">Uses</th>
                <th scope="col">Expires</th>
                <th scope="col">Status</th>
                <th scope="col" />
              </tr>
            </thead>
            <tbody>
              {items.map((link) => {
                const url = linkUrl(link.slug);
                return (
                  <tr key={link.id}>
                    <td className="wp-mono">{link.slug}</td>
                    <td>{formatAmount(link.amount)}</td>
                    <td>
                      {link.uses}
                      {link.maxUses !== null ? ` / ${link.maxUses}` : ""}
                    </td>
                    <td>
                      {link.expiresAt
                        ? new Date(link.expiresAt).toLocaleDateString()
                        : "—"}
                    </td>
                    <td>
                      <Badge tone={status(link) === "ACTIVE" ? "success" : "neutral"}>
                        {status(link)}
                      </Badge>
                    </td>
                    <td>
                      <div className="wp-row">
                        <Button
                          small
                          variant="secondary"
                          onClick={() => void copy(link.slug)}
                          disabled={!url}
                          title={
                            url
                              ? undefined
                              : checkoutResolution.error ?? "Checkout link unavailable"
                          }
                          ariaDescribedBy={url ? undefined : "checkout-link-unavailable"}
                        >
                          Copy link
                        </Button>
                        {url ? (
                          <a href={url} target="_blank" rel="noreferrer noopener">
                            Open
                          </a>
                        ) : (
                          <span id="checkout-link-unavailable" className="wp-muted">
                            Link unavailable
                          </span>
                        )}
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
      </Card>
    </div>
  );
}

