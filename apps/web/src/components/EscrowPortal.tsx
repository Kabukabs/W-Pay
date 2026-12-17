"use client";

import { useCallback, useEffect, useState } from "react";
import type { WPayApi } from "@wpay/sdk/api";
import type { EscrowRecord, TransactionIntent } from "@wpay/types";
import {
  Alert,
  AssetSummary,
  Badge,
  Button,
  Card,
  PageHeader,
  statusTone,
} from "@wpay/ui";
import { formatAssetAmount, useAssetCatalogue } from "@wpay/hooks/assets";
import type { Session } from "@wpay/hooks/session";
import { CheckoutAuth } from "./SubscriberPlanCheckout";

type EscrowAction = "release" | "refund" | "dispute" | "resolve";

export default function EscrowPortal({
  api,
  session,
  escrowId,
}: {
  api: WPayApi;
  session: Session;
  escrowId?: string;
}): React.ReactElement {
  const [id, setId] = useState(escrowId ?? "");
  const [escrow, setEscrow] = useState<EscrowRecord | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{
    action: EscrowAction;
    intent: TransactionIntent;
  } | null>(null);
  const catalogue = useAssetCatalogue(api, Boolean(session.token));

  useEffect(() => {
    if (escrowId) {
      setId(escrowId);
      return;
    }
    const params = new URLSearchParams(window.location.search);
    const queryId = params.get("escrow");
    if (queryId) {
      setId(queryId);
      return;
    }
    const match = window.location.pathname.match(/^\/escrow\/([^/]+)\/?$/);
    if (match?.[1]) setId(decodeURIComponent(match[1]));
  }, [escrowId]);

  const load = useCallback(async () => {
    if (!id || !session.token) return;
    setLoading(true);
    setError(null);
    try {
      setEscrow(await api.escrows.get(id));
    } catch (cause) {
      setEscrow(null);
      setError(cause instanceof Error ? cause.message : "escrow not found");
    } finally {
      setLoading(false);
    }
  }, [api, id, session.token]);

  useEffect(() => {
    void load();
  }, [load]);

  const address = session.user?.stellarAddress ?? null;
  const role = session.user?.role ?? "USER";
  const staff = role === "ADMIN" || role === "OPERATOR";

  async function submitAction(
    entry: { action: EscrowAction; intent: TransactionIntent },
  ): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const { connectFreighter, assertFreighterNetwork } = await import("@wpay/hooks/freighter");
      const connected = await connectFreighter();
      const walletApi = connected.wallet;
      await assertFreighterNetwork(entry.intent.networkPassphrase, walletApi);
      const signed = await walletApi.signTransaction(entry.intent.xdr, {
        networkPassphrase: entry.intent.networkPassphrase,
        address: connected.address,
      });
      const result = await api.raw<{ hash: string; status: string }>(
        "POST",
        "/v1/transactions/submit",
        { xdr: signed.signedTxXdr },
      );
      if (result.status !== "SUCCESS") {
        throw new Error(`transaction ${result.status.toLowerCase()} (${result.hash})`);
      }
      setNotice(`Escrow ${entry.action} confirmed on chain: ${result.hash}`);
      setPending(null);
      await load();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : `could not ${entry.action} escrow`,
      );
    } finally {
      setBusy(false);
    }
  }

  async function act(action: EscrowAction, releaseToPayee?: boolean): Promise<void> {
    if (!escrow) return;
    setError(null);
    setNotice(null);
    try {
      const intent = await api.escrows.intent(escrow.id, action, releaseToPayee);
      const entry = { action, intent };
      setPending(entry);
      setNotice(`Escrow ${action} transaction built. Sign it in your wallet.`);
      await submitAction(entry);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : `could not ${action} escrow`);
    }
  }

  if (!session.restoring && !session.token) {
    return (
      <main className="wp-container checkout-shell">
        <PageHeader title="Escrow" description="Sign in to view escrows you participate in." />
        <CheckoutAuth session={session} />
      </main>
    );
  }

  const released = Boolean(escrow && new Date(escrow.releaseAt).getTime() <= Date.now());
  const canRelease =
    escrow?.status === "FUNDED" &&
    (staff ||
      address === escrow.payerAddress ||
      address === escrow.arbiterAddress ||
      (address === escrow.payeeAddress && released));
  const canRefund =
    escrow?.status === "FUNDED" &&
    (staff ||
      address === escrow.arbiterAddress ||
      (address === escrow.payerAddress && !released));
  const canDispute =
    escrow?.status === "FUNDED" &&
    (staff || address === escrow.payerAddress || address === escrow.payeeAddress);
  const canResolve =
    escrow?.status === "DISPUTED" && (role === "OPERATOR" || role === "ADMIN");
  const asset = catalogue.resolve(escrow?.token ?? "");

  return (
    <main className="wp-container checkout-shell">
      <PageHeader title="Escrow" description="Participant view with wallet-signed escrow actions." />
      {loading ? (
        <Card title="Loading escrow">
          <p className="wp-muted" role="status">
            Loading escrow…
          </p>
        </Card>
      ) : null}
      {error ? <Alert tone="error">{error}</Alert> : null}
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      {pending && !busy ? (
        <Card title="Pending escrow transaction">
          <p className="wp-muted">
            The {pending.action} transaction was built but not confirmed. Sign it to continue.
          </p>
          <Button loading={busy} onClick={() => void submitAction(pending)}>
            Sign escrow transaction
          </Button>
        </Card>
      ) : null}
      {escrow ? (
        <Card title={`Escrow ${escrow.id}`}>
          <div className="wp-stack">
            <div className="wp-row">
              <Badge tone={statusTone(escrow.status)}>{escrow.status}</Badge>
              <span className="wp-muted">Merchant {escrow.merchantId}</span>
            </div>
            <div>
              Amount {formatAssetAmount(escrow.amount, asset)} <AssetSummary asset={asset} />
            </div>
            <div>
              Payer: <span className="wp-mono">{escrow.payerAddress}</span>
            </div>
            <div>
              Payee: <span className="wp-mono">{escrow.payeeAddress}</span>
            </div>
            <div>
              Arbiter: <span className="wp-mono">{escrow.arbiterAddress}</span>
            </div>
            <div>Release at: {new Date(escrow.releaseAt).toLocaleString()}</div>
            <div>
              On-chain escrow id:{" "}
              <span className="wp-mono">{escrow.contractEscrowId ?? "pending indexer"}</span>
            </div>
            <div className="wp-row">
              {canRelease ? (
                <Button loading={busy} onClick={() => void act("release")}>
                  Release
                </Button>
              ) : null}
              {canRefund ? (
                <Button variant="secondary" loading={busy} onClick={() => void act("refund")}>
                  Refund
                </Button>
              ) : null}
              {canDispute ? (
                <Button variant="secondary" loading={busy} onClick={() => void act("dispute")}>
                  Dispute
                </Button>
              ) : null}
              {canResolve ? (
                <>
                  <Button loading={busy} onClick={() => void act("resolve", true)}>
                    Resolve to payee
                  </Button>
                  <Button
                    variant="secondary"
                    loading={busy}
                    onClick={() => void act("resolve", false)}
                  >
                    Resolve to payer
                  </Button>
                </>
              ) : null}
            </div>
          </div>
        </Card>
      ) : null}
    </main>
  );
}
