import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PublicInvoiceRecord } from "@wpay/types";
import { Alert, Badge, Brand, Button, Card, Field, Input } from "@wpay/ui";
import { resolveApiBaseUrl } from "@wpay/hooks";
import { WPayApi } from "@wpay/sdk";
import { resolveCheckoutBaseUrl } from "./config";
import {
  buildCheckoutLink,
  lookupValidationError,
  normalizeInvoiceNumber,
  readInvoiceDeepLink,
} from "./invoice";
import { InvoiceCard } from "./invoice-card";

async function writeClipboard(text: string): Promise<void> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch {
    // Some iOS/WebKit and embedded webviews reject the async clipboard API.
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } finally {
    document.body.removeChild(area);
  }
  if (!copied) throw new Error("clipboard unavailable");
}

export function App(): React.ReactElement {
  const viteEnv = import.meta.env as unknown as Record<string, string | undefined>;
  const resolved = resolveApiBaseUrl(viteEnv?.VITE_API_URL, "VITE_API_URL");
  const checkout = resolveCheckoutBaseUrl(viteEnv?.VITE_CHECKOUT_URL, "VITE_CHECKOUT_URL");
  const api = useMemo(() => new WPayApi({ baseUrl: resolved.url }), [resolved.url]);
  const [number, setNumber] = useState("");
  const [invoice, setInvoice] = useState<PublicInvoiceRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const autoLookedUp = useRef<string | null>(null);

  const lookupNumber = useCallback(async (raw: string): Promise<void> => {
    const validation = lookupValidationError(raw);
    if (validation) {
      setInvoice(null);
      setError(validation);
      return;
    }
    if (resolved.error) {
      setInvoice(null);
      setError(resolved.error);
      return;
    }
    const normalized = normalizeInvoiceNumber(raw);
    setNumber(normalized);
    setBusy(true);
    setError(null);
    setInvoice(null);
    setCopied(false);
    try {
      const found = await api.invoices.public(normalized);
      setInvoice(found);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "lookup failed");
    } finally {
      setBusy(false);
    }
  }, [api, resolved.error]);

  useEffect(() => {
    const link = readInvoiceDeepLink(window.location.search);
    if (link.error) {
      setError(link.error);
      return;
    }
    if (!link.number || autoLookedUp.current === link.number) return;
    autoLookedUp.current = link.number;
    setNumber(link.number);
    void lookupNumber(link.number);
  }, [lookupNumber]);

  async function lookup(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    await lookupNumber(number);
  }

  async function copyLink(): Promise<void> {
    if (!invoice) return;
    if (checkout.error) {
      setError(checkout.error);
      return;
    }
    const url = buildCheckoutLink(checkout.url, invoice.number);
    try {
      await writeClipboard(url);
      setCopied(true);
      setError(null);
    } catch {
      setError("clipboard is not available on this device");
    }
  }

  const configError = resolved.error ?? checkout.error;

  return (
    <main className="mobile-shell">
      <h1 className="wp-sr-only">W-Pay mobile invoice lookup</h1>
      <div className="mobile-brand">
        <Brand />
        <Badge tone="neutral">Lookup</Badge>
      </div>

      {configError ? (
        <div style={{ marginBottom: 14 }}>
          <Alert tone="error">{configError}</Alert>
        </div>
      ) : null}

      <Card title="Pay an invoice" description="Enter the invoice number from your receipt.">
        <form onSubmit={lookup} className="wp-stack">
          <Field label="Invoice number">
            <Input value={number} onChange={setNumber} placeholder="INV-…" required />
          </Field>
          <Button type="submit" loading={busy}>
            Look up
          </Button>
        </form>
      </Card>

      {error ? (
        <div style={{ marginTop: 14 }}>
          <Alert tone="error">{error}</Alert>
        </div>
      ) : null}

      {invoice ? (
        <div style={{ marginTop: 14 }}>
          <InvoiceCard invoice={invoice} copied={copied} onCopyLink={() => void copyLink()} />
        </div>
      ) : null}

      <p className="mobile-note">
        W-Pay · Read-only invoice lookup · Payments open in the browser checkout
        {configError ? " · Configuration required" : ""}
      </p>
    </main>
  );
}
