"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import type { InvoiceRecord, PublicInvoiceRecord, PublicPaymentLinkRecord } from "@wpay/types";
import {
  Alert,
  AssetSummary,
  Badge,
  Brand,
  Button,
  Card,
  Field,
  Input,
  shortAddress,
  statusTone,
} from "@wpay/ui";
import { formatAssetAmount } from "@wpay/hooks/assets";
import type { FreighterLike } from "@wpay/hooks/freighter";
import { useSession } from "@wpay/hooks/session";
import QrBoundary from "../components/QrBoundary";
import {
  clearPendingCheckout,
  normalizeInvoiceNumber,
  readPendingCheckout,
  savePendingCheckout,
} from "../lib/checkout-recovery";
import { safeHttpUrl } from "../lib/safe-url";

function formatDate(value: string | null): string {
  if (!value) return "—";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

function explorerNetwork(networkPassphrase: string | null): "public" | "testnet" | null {
  if (!networkPassphrase) return "testnet";
  if (networkPassphrase.startsWith("Public Global Stellar Network")) return "public";
  if (networkPassphrase.startsWith("Test SDF Network")) return "testnet";
  return null;
}

function explorerUrl(hash: string, networkPassphrase: string | null): string | null {
  const network = explorerNetwork(networkPassphrase);
  return network ? `https://stellar.expert/explorer/${network}/tx/${hash}` : null;
}

/** Loaded only after an invoice is resolved so QR code never enters the initial bundle. */
const CheckoutQr = dynamic(() => import("../components/CheckoutQr"), {
  ssr: false,
  loading: () => (
    <div className="checkout-qr">
      <p className="wp-muted" role="status">
        Loading QR code…
      </p>
    </div>
  ),
});

const SubscriberPlanCheckout = dynamic(
  () => import("../components/SubscriberPlanCheckout"),
  { ssr: false },
);

const MySubscriptions = dynamic(() => import("../components/MySubscriptions"), {
  ssr: false,
});

const EscrowPortal = dynamic(() => import("../components/EscrowPortal"), {
  ssr: false,
});

type Phase = "idle" | "signing" | "submitting" | "confirming" | "confirmed";

const POLL_BASE_MS = 2_000;
const POLL_MAX_MS = 15_000;

/** Stored values predate the scheme check, so unsafe ones stay plain text. */
function MerchantWebsite({ url }: { url: string }): React.ReactElement {
  const href = safeHttpUrl(url);
  if (!href) return <span className="wp-muted">{url}</span>;
  return (
    <a href={href} target="_blank" rel="noreferrer noopener">
      {url}
    </a>
  );
}

export default function CheckoutPage(): React.ReactElement {
  const session = useSession();
  const { api } = session;
  const [number, setNumber] = useState("");
  const [invoice, setInvoice] = useState<PublicInvoiceRecord | null>(null);
  const [link, setLink] = useState<PublicPaymentLinkRecord | null>(null);
  const [wallet, setWallet] = useState<string | null>(null);
  const walletProvider = useRef<FreighterLike | null>(null);
  const [networkPassphrase, setNetworkPassphrase] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<string | null>(null);
  const [ledger, setLedger] = useState<number | null>(null);
  const [portal, setPortal] = useState<
    { kind: "plan" | "escrow"; id: string } | null
  >(null);

  const mounted = useRef(true);
  const invoiceRef = useRef<PublicInvoiceRecord | null>(null);
  const txHashRef = useRef<string | null>(null);
  const phaseRef = useRef<Phase>("idle");
  const pollInFlight = useRef(false);
  const confirmInFlight = useRef(false);
  invoiceRef.current = invoice;
  txHashRef.current = txHash;
  phaseRef.current = phase;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const expired = useMemo(
    () =>
      Boolean(invoice && invoice.status === "OPEN" && new Date(invoice.dueAt).getTime() < Date.now()),
    [invoice],
  );
  const paid = invoice?.status === "PAID";
  const awaitingConfirm = Boolean(txHash) && phase === "confirming";
  const explorer = txHash ? explorerUrl(txHash, networkPassphrase) : null;

  function finishConfirmed(confirmed: InvoiceRecord, fallbackHash: string): void {
    const confirmedHash = confirmed.txHash ?? fallbackHash;
    const invoiceNumber = invoiceRef.current?.number ?? confirmed.number;
    setInvoice((current) =>
      current ? { ...current, ...confirmed, txHash: confirmedHash } : current,
    );
    setTxHash(confirmedHash);
    setPhase("confirmed");
    setError(null);
    clearPendingCheckout(invoiceNumber);
  }

  /** Applies a public invoice snapshot. Returns true when the invoice is terminal. */
  function applyInvoiceStatus(latest: PublicInvoiceRecord): boolean {
    setInvoice(latest);
    if (latest.status === "PAID") {
      setTxHash(latest.txHash ?? txHashRef.current);
      setPhase("confirmed");
      setError(null);
      clearPendingCheckout(latest.number);
      return true;
    }
    if (latest.status === "CANCELLED" || latest.status === "EXPIRED") {
      clearPendingCheckout(latest.number);
      setTxHash(null);
      setLedger(null);
      setPhase("idle");
      return true;
    }
    if (latest.txHash && latest.txHash !== txHashRef.current) {
      setTxHash(latest.txHash);
    }
    return false;
  }

  async function lookupNumber(value: string): Promise<void> {
    setError(null);
    setTxHash(null);
    setLedger(null);
    setPhase("idle");
    setInvoice(null);
    setBusy(true);
    try {
      const found = await api.invoices.public(normalizeInvoiceNumber(value));
      if (!mounted.current) return;
      setInvoice(found);
      if (found.status === "PAID") {
        clearPendingCheckout(found.number);
        if (found.txHash) setTxHash(found.txHash);
        setPhase("confirmed");
      } else if (found.status === "CANCELLED" || found.status === "EXPIRED") {
        clearPendingCheckout(found.number);
      } else {
        const pending = readPendingCheckout(found.number);
        const recoveredHash = pending?.txHash ?? found.txHash ?? null;
        if (recoveredHash) {
          setTxHash(recoveredHash);
          setPhase("confirming");
        }
      }
    } catch (cause) {
      if (mounted.current) {
        setError(cause instanceof Error ? cause.message : "invoice lookup failed");
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  async function lookup(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (!number.trim()) {
      setError("Enter an invoice number.");
      return;
    }
    await lookupNumber(number);
  }

  // The extension and merchant apps link here with ?invoice=NUMBER, and
  // payment links use ?link=SLUG. A link is only redeemed when the payer
  // explicitly continues, so prefetching never burns a limited redemption.
  useEffect(() => {
    const path = window.location.pathname;
    const pathPlan = path.match(/^\/subscribe\/([^/]+)\/?$/);
    const pathEscrow = path.match(/^\/escrow\/([^/]+)\/?$/);
    const params = new URLSearchParams(window.location.search);
    const planParam = params.get("plan");
    const escrowParam = params.get("escrow");
    if (pathPlan?.[1] || planParam) {
      setPortal({ kind: "plan", id: decodeURIComponent(pathPlan?.[1] ?? planParam ?? "") });
      return;
    }
    if (pathEscrow?.[1] || escrowParam) {
      setPortal({ kind: "escrow", id: decodeURIComponent(pathEscrow?.[1] ?? escrowParam ?? "") });
      return;
    }
    const preset = params.get("invoice");
    if (preset) {
      setNumber(preset);
      void lookupNumber(preset);
      return;
    }
    const slug = params.get("link");
    if (!slug) return;
    setBusy(true);
    api.paymentLinks
      .public(slug)
      .then((found) => {
        setLink(found);
        setError(found.redeemable ? null : "This payment link is no longer accepting payments.");
      })
      .catch((cause: unknown) =>
        setError(cause instanceof Error ? cause.message : "payment link lookup failed"),
      )
      .finally(() => setBusy(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function redeemLink(): Promise<void> {
    if (!link) return;
    setBusy(true);
    setError(null);
    try {
      const created = await api.paymentLinks.redeem(link.slug);
      setInvoice(created);
      setNumber(created.number);
      setLink(null);
      window.history.replaceState(null, "", `?invoice=${encodeURIComponent(created.number)}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not start checkout");
    } finally {
      setBusy(false);
    }
  }

  async function connect(): Promise<void> {
    setError(null);
    setBusy(true);
    try {
      const { connectFreighter } = await import("@wpay/hooks/freighter");
      const connected = await connectFreighter();
      walletProvider.current = connected.wallet;
      setWallet(connected.address);
    } catch (cause) {
      walletProvider.current = null;
      setError(cause instanceof Error ? cause.message : "could not connect wallet");
    } finally {
      setBusy(false);
    }
  }

  function disconnect(): void {
    walletProvider.current = null;
    setWallet(null);
    setPhase((current) => (current === "confirming" ? current : "idle"));
    setError(null);
  }

  async function confirmExisting(hash: string): Promise<void> {
    const current = invoiceRef.current;
    if (!current || confirmInFlight.current) return;
    confirmInFlight.current = true;
    setBusy(true);
    setError(null);
    setPhase("confirming");
    try {
      const confirmed = await api.invoices.confirmPayment(current.number, hash);
      if (!mounted.current) return;
      finishConfirmed(confirmed, hash);
    } catch (cause) {
      if (!mounted.current) return;
      // The transaction is already on chain; never ask for a second signature.
      setPhase("confirming");
      setError(cause instanceof Error ? cause.message : "confirmation failed");
    } finally {
      confirmInFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function refreshStatus(): Promise<void> {
    const current = invoiceRef.current;
    if (!current || pollInFlight.current) return;
    pollInFlight.current = true;
    try {
      let latest: PublicInvoiceRecord;
      try {
        latest = await api.invoices.public(current.number);
      } catch {
        return;
      }
      if (!mounted.current) return;
      if (applyInvoiceStatus(latest)) return;
      const hash = txHashRef.current;
      if (latest.status === "OPEN" && phaseRef.current === "confirming" && hash) {
        if (confirmInFlight.current) return;
        confirmInFlight.current = true;
        try {
          const confirmed = await api.invoices.confirmPayment(latest.number, hash);
          if (mounted.current) finishConfirmed(confirmed, hash);
        } catch {
          // Stay in confirming: the network may not have surfaced the tx yet.
        } finally {
          confirmInFlight.current = false;
        }
      }
    } finally {
      pollInFlight.current = false;
    }
  }

  async function checkStatus(): Promise<void> {
    const current = invoiceRef.current;
    if (!current) return;
    setBusy(true);
    setError(null);
    try {
      let latest: PublicInvoiceRecord;
      try {
        latest = await api.invoices.public(current.number);
      } catch (cause) {
        if (mounted.current) {
          setError(cause instanceof Error ? cause.message : "status check failed");
        }
        return;
      }
      if (!mounted.current) return;
      if (applyInvoiceStatus(latest)) return;
      const hash = txHashRef.current;
      if (latest.status === "OPEN" && phaseRef.current === "confirming" && hash) {
        await confirmExisting(hash);
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  async function pay(): Promise<void> {
    if (!invoice) return;
    if (expired) {
      setError("This invoice has passed its due date. Ask the merchant for a new invoice.");
      return;
    }
    if (txHash && phase === "confirming") {
      await confirmExisting(txHash);
      return;
    }
    setBusy(true);
    setError(null);
    setTxHash(null);
    setLedger(null);
    let signedHash: string | null = null;
    let signedAt: number | null = null;
    try {
      const [{ assertFreighterNetwork, connectFreighter }, { transactionHashFromXdr }] = await Promise.all([
        import("@wpay/hooks/freighter"),
        import("@wpay/sdk/soroban"),
      ]);
      let walletApi = walletProvider.current;
      let payer = wallet;
      if (!walletApi || !payer) {
        const connected = await connectFreighter();
        walletProvider.current = connected.wallet;
        walletApi = connected.wallet;
        payer = connected.address;
        setWallet(payer);
      }

      setPhase("signing");
      const intent = await api.invoices.payIntent(invoice.number, payer);
      setNetworkPassphrase(intent.networkPassphrase);
      await assertFreighterNetwork(intent.networkPassphrase, walletApi);
      const signed = await walletApi.signTransaction(intent.xdr, {
        networkPassphrase: intent.networkPassphrase,
        address: payer,
      });

      // Derive the hash before submitting: if the submit response is lost but
      // the transaction landed, confirmation can still target the real tx.
      signedHash = transactionHashFromXdr(signed.signedTxXdr, intent.networkPassphrase);
      signedAt = Date.now();
      setTxHash(signedHash);
      savePendingCheckout(invoice.number, signedHash, signedAt);

      setPhase("submitting");
      let submitted: { hash: string; status: string; ledger?: number | null };
      try {
        submitted = await api.raw<{ hash: string; status: string; ledger?: number | null }>(
          "POST",
          "/v1/transactions/submit",
          { xdr: signed.signedTxXdr },
        );
      } catch (cause) {
        const reason = cause instanceof Error ? cause.message : "submit failed";
        throw new Error(
          `submission status is unknown (${reason}); the signed transaction will be checked on chain`,
        );
      }
      if (submitted.hash !== signedHash) {
        signedHash = submitted.hash;
        setTxHash(submitted.hash);
        savePendingCheckout(invoice.number, submitted.hash, signedAt ?? Date.now());
      }
      setTxHash(submitted.hash);
      setLedger(submitted.ledger ?? null);
      if (submitted.status === "FAILED") {
        // The ledger rejected it, so a fresh intent is safe.
        signedHash = null;
        setTxHash(null);
        setPhase("idle");
        clearPendingCheckout(invoice.number);
        throw new Error(`transaction failed on chain (${submitted.hash})`);
      }
      if (submitted.status !== "SUCCESS") {
        throw new Error(
          `transaction is ${submitted.status.toLowerCase()} (${submitted.hash}); retry confirmation`,
        );
      }

      setPhase("confirming");
      if (!confirmInFlight.current) {
        confirmInFlight.current = true;
        try {
          const confirmed = await api.invoices.confirmPayment(invoice.number, submitted.hash);
          if (!mounted.current) return;
          finishConfirmed(confirmed, submitted.hash);
        } finally {
          confirmInFlight.current = false;
        }
      }
    } catch (cause) {
      if (signedHash) {
        savePendingCheckout(invoice.number, signedHash, signedAt ?? Date.now());
        setPhase("confirming");
      } else {
        setPhase("idle");
      }
      setError(cause instanceof Error ? cause.message : "payment failed");
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  useEffect(() => {
    const invoiceNumber = invoice?.number;
    const status = invoice?.status;
    const shouldPoll = Boolean(
      invoiceNumber && phase !== "confirmed" && (status === "OPEN" || phase === "confirming"),
    );
    if (!shouldPoll) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;
    const schedule = () => {
      const delay = Math.min(POLL_BASE_MS * 2 ** Math.min(attempt, 3), POLL_MAX_MS);
      timer = setTimeout(() => {
        void tick();
      }, delay);
    };
    const tick = async () => {
      if (cancelled) return;
      if (typeof document !== "undefined" && document.hidden) {
        schedule();
        return;
      }
      await refreshStatus();
      if (cancelled) return;
      attempt += 1;
      schedule();
    };
    const onVisibility = () => {
      if (cancelled || (typeof document !== "undefined" && document.hidden)) return;
      if (timer) clearTimeout(timer);
      attempt = 0;
      void tick();
    };
    schedule();
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
    };
    // refreshStatus reads the latest invoice and hash through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoice?.number, invoice?.status, phase, txHash]);

  if (session.configError) {
    return (
      <main className="wp-container checkout-shell">
        <div className="checkout-brand">
          <Brand />
        </div>
        <Card title="Checkout unavailable">
          <Alert tone="error">{session.configError}</Alert>
          <p className="wp-muted">
            This deployment is missing NEXT_PUBLIC_API_URL. An operator must point it at the
            public W-Pay API before invoices can be paid.
          </p>
        </Card>
      </main>
    );
  }

  if (portal?.kind === "escrow") {
    return <EscrowPortal api={api} session={session} escrowId={portal.id} />;
  }

  if (portal?.kind === "plan") {
    return (
      <main className="wp-container checkout-shell">
        <div className="checkout-brand">
          <Brand />
          <div className="wp-row">
            <Badge tone="neutral">Stellar · Soroban</Badge>
            <Link href="/landing" className="checkout-link">
              About W-Pay
            </Link>
          </div>
        </div>
        <h1 className="wp-sr-only">Subscription checkout</h1>
        <SubscriberPlanCheckout api={api} session={session} planId={portal.id} />
      </main>
    );
  }

  const steps = [
    { key: "invoice", label: "Invoice", done: Boolean(invoice) },
    { key: "wallet", label: "Wallet", done: Boolean(wallet) },
    {
      key: "sign",
      label: "Sign & submit",
      done: phase === "confirming" || phase === "confirmed",
    },
    { key: "confirmed", label: "Confirmed", done: paid || phase === "confirmed" },
  ];

  return (
    <main className="wp-container checkout-shell">
      <h1 className="wp-sr-only">W-Pay checkout</h1>
      <div className="checkout-brand">
        <Brand />
        <div className="wp-row">
          <Badge tone="neutral">Stellar · Soroban</Badge>
          <Link href="/landing" className="checkout-link">
            About W-Pay
          </Link>
        </div>
      </div>

      <ol className="checkout-steps" aria-label="Payment progress">
        {steps.map((step) => (
          <li key={step.key} data-done={step.done} aria-current={step.done ? "step" : undefined}>
            <span aria-hidden>{step.done ? "✓" : "•"}</span> {step.label}
          </li>
        ))}
      </ol>

      <Card>
        <form onSubmit={lookup} className="wp-stack">
          <Field label="Invoice number" hint="Example: INV-202611-A1B2C3D4E5F60718">
            <Input value={number} onChange={setNumber} placeholder="INV-…" required />
          </Field>
          <Button type="submit" loading={busy && !invoice}>
            Find invoice
          </Button>
        </form>
      </Card>

      {link && !invoice ? (
        <div className="checkout-gap">
          <Card>
            <div className="checkout-merchant">
              <div className="checkout-avatar" aria-hidden>
                {(link.merchantName ?? "W").slice(0, 1).toUpperCase()}
              </div>
              <div>
                <div className="wp-label">Paying</div>
                <strong>{link.merchantName}</strong>
                {link.merchantWebsite ? (
                  <div>
                    <MerchantWebsite url={link.merchantWebsite} />
                  </div>
                ) : null}
                {link.description ? <p className="wp-muted">{link.description}</p> : null}
              </div>
              <Badge tone={link.redeemable ? "neutral" : "danger"}>
                {link.redeemable ? "Payment link" : "Unavailable"}
              </Badge>
            </div>

            <div className="checkout-amount-row">
              <div>
                <div className="wp-label">Amount due</div>
                <div className="checkout-amount">{formatAssetAmount(link.amount, link.asset)}</div>
                <div className="wp-muted">
                  <AssetSummary asset={link.asset} />
                </div>
              </div>
              <div className="checkout-meta">
                {link.expiresAt ? (
                  <div>
                    <span className="wp-label">Expires</span>
                    <span>{formatDate(link.expiresAt)}</span>
                  </div>
                ) : null}
                {link.maxUses !== null ? (
                  <div>
                    <span className="wp-label">Remaining</span>
                    <span>{Math.max(link.maxUses - link.uses, 0)} / {link.maxUses}</span>
                  </div>
                ) : null}
              </div>
            </div>

            <div className="checkout-actions">
              <Button onClick={redeemLink} loading={busy} disabled={!link.redeemable || busy}>
                Continue to payment
              </Button>
            </div>
            <p className="wp-muted">
              Continuing creates an invoice for this payment, valid for 24 hours.
            </p>
          </Card>
        </div>
      ) : null}

      {error ? (
        <div className="checkout-gap">
          <Alert tone="error">{error}</Alert>
          {invoice && invoice.status === "OPEN" && !expired && !awaitingConfirm ? (
            <div className="checkout-actions">
              <Button variant="secondary" onClick={() => void pay()} loading={busy}>
                Retry payment
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {invoice && invoice.status === "OPEN" && awaitingConfirm && txHash ? (
        <div className="checkout-gap">
          <Alert tone="info">
            <strong>Confirming payment on chain.</strong> A signed transaction for this invoice is
            awaiting confirmation. You do not need to sign it again. Transaction:{" "}
            <span className="wp-mono">{txHash}</span>
          </Alert>
          <div className="checkout-actions">
            <Button onClick={() => void confirmExisting(txHash)} loading={busy}>
              Retry confirmation
            </Button>
            <Button variant="secondary" onClick={() => void checkStatus()} disabled={busy}>
              Refresh status
            </Button>
          </div>
        </div>
      ) : null}

      {invoice ? (
        <div className="checkout-gap">
          <Card>
            <div className="checkout-merchant">
              <div className="checkout-avatar" aria-hidden>
                {(invoice.merchantName ?? "W").slice(0, 1).toUpperCase()}
              </div>
              <div>
                <div className="wp-label">Paying</div>
                <strong>{invoice.merchantName ?? "W-Pay merchant"}</strong>
                {invoice.merchantWebsite ? (
                  <div>
                    <MerchantWebsite url={invoice.merchantWebsite} />
                  </div>
                ) : null}
                {invoice.merchantDescription ? (
                  <p className="wp-muted">{invoice.merchantDescription}</p>
                ) : null}
              </div>
              <Badge tone={statusTone(invoice.status)}>{invoice.status}</Badge>
            </div>

            <div className="checkout-amount-row">
              <div>
                <div className="wp-label">Amount due</div>
                <div className="checkout-amount">{formatAssetAmount(invoice.amount, invoice.asset)}</div>
                <div className="wp-muted">
                  {invoice.asset ? (
                    <AssetSummary asset={invoice.asset} />
                  ) : (
                    `Unverified asset · ${shortAddress(invoice.token)}`
                  )}{" "}
                  · {invoice.number}
                </div>
              </div>
              <div className="checkout-meta">
                <div>
                  <span className="wp-label">Due</span>
                  <span>{formatDate(invoice.dueAt)}</span>
                </div>
                {invoice.memo ? (
                  <div>
                    <span className="wp-label">Memo</span>
                    <span className="wp-mono">{invoice.memo}</span>
                  </div>
                ) : null}
              </div>
            </div>

            {invoice.status === "OPEN" && !expired ? (
              <QrBoundary>
                <CheckoutQr number={invoice.number} />
              </QrBoundary>
            ) : null}

            {invoice.fee && invoice.net ? (
              <dl className="checkout-breakdown">
                <div>
                  <dt>Invoice amount</dt>
                  <dd>{formatAssetAmount(invoice.amount, invoice.asset)}</dd>
                </div>
                <div>
                  <dt>
                    Platform fee ({(invoice.feeBps / 100).toFixed(2)}%)
                    <span className="wp-muted"> included, deducted from merchant proceeds</span>
                  </dt>
                  <dd>{formatAssetAmount(invoice.fee, invoice.asset)}</dd>
                </div>
                <div>
                  <dt>Merchant receives</dt>
                  <dd>{formatAssetAmount(invoice.net, invoice.asset)}</dd>
                </div>
              </dl>
            ) : null}

            {expired ? (
              <div className="checkout-gap-sm">
                <Alert tone="error">
                  This invoice expired on {formatDate(invoice.dueAt)}. Ask the merchant for a new
                  invoice.
                </Alert>
              </div>
            ) : null}

            {!paid && invoice.status !== "OPEN" && !expired ? (
              <div className="checkout-gap-sm">
                <Alert tone="info">This invoice is {invoice.status.toLowerCase()} and cannot be paid.</Alert>
              </div>
            ) : null}

            <div className="checkout-actions">
              {wallet ? (
                <div className="checkout-wallet">
                  <span className="wp-mono" title={wallet}>
                    Wallet {shortAddress(wallet)}
                  </span>
                  <Button variant="secondary" small onClick={disconnect}>
                    Disconnect
                  </Button>
                </div>
              ) : (
                <Button variant="secondary" onClick={connect}>
                  Connect wallet
                </Button>
              )}
              <Button
                onClick={pay}
                loading={busy && Boolean(invoice) && phase !== "idle"}
                disabled={
                  !wallet || invoice.status !== "OPEN" || expired || busy || awaitingConfirm
                }
              >
                Pay invoice
              </Button>
            </div>

            {busy && phase !== "idle" ? (
              <p className="wp-muted" role="status">
                {phase === "signing"
                  ? "Waiting for your wallet to sign the transaction…"
                  : phase === "submitting"
                    ? "Submitting the signed transaction to Stellar…"
                    : "Confirming the transaction on chain…"}
              </p>
            ) : null}
          </Card>
        </div>
      ) : null}

      {paid || phase === "confirmed" ? (
        <div className="checkout-gap">
          <Alert tone="success">
            {txHash
              ? `Payment confirmed on chain: ${txHash}`
              : "This invoice has already been paid."}
          </Alert>
          <Card title="Payment receipt">
            <dl className="checkout-breakdown">
              <div>
                <dt>Merchant</dt>
                <dd>{invoice?.merchantName ?? "W-Pay merchant"}</dd>
              </div>
              <div>
                <dt>Amount paid</dt>
                <dd>{invoice ? formatAssetAmount(invoice.amount, invoice.asset) : "—"}</dd>
              </div>
              {invoice?.fee && invoice.net ? (
                <>
                  <div>
                    <dt>Platform fee</dt>
                    <dd>{formatAssetAmount(invoice.fee, invoice.asset)}</dd>
                  </div>
                  <div>
                    <dt>Merchant receives</dt>
                    <dd>{formatAssetAmount(invoice.net, invoice.asset)}</dd>
                  </div>
                </>
              ) : null}
              <div>
                <dt>Paid</dt>
                <dd>{formatDate(invoice?.paidAt ?? null)}</dd>
              </div>
              {txHash ? (
                <div>
                  <dt>Transaction</dt>
                  <dd className="wp-mono" title={txHash}>
                    {txHash}
                    {ledger ? <span className="wp-muted"> · ledger {ledger}</span> : null}
                  </dd>
                </div>
              ) : null}
            </dl>
            {explorer ? (
              <a
                className="checkout-explorer"
                href={explorer}
                target="_blank"
                rel="noreferrer noopener"
              >
                View transaction on Stellar Expert ↗
              </a>
            ) : null}
          </Card>
        </div>
      ) : null}

      {session.token ? (
        <MySubscriptions api={api} session={session} />
      ) : null}

      <p className="checkout-footer">
        Payments settle on the Stellar network. Contract addresses are configured by the operator;
        this app never claims a payment succeeded without a network response.{" "}
        <Link href="/landing">Learn more about W-Pay</Link>.
      </p>
    </main>
  );
}
