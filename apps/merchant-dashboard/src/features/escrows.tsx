"use client";

import { useCallback, useState } from "react";
import type { WPayApi } from "@wpay/sdk/api";
import type { EscrowRecord, MerchantRecord, TransactionIntent } from "@wpay/types";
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
import type { Session } from "@wpay/hooks/session";
import { usePagination } from "@wpay/hooks";
import { useAssetCatalogue, formatAssetAmount, type AssetCatalogue } from "@wpay/hooks/assets";
import { freighterAddress, signWithFreighter } from "@wpay/hooks/freighter";
import { usePanelState } from "@wpay/hooks/tabs";
import { TableRegion } from "../components/TableRegion";

const STELLAR_ADDRESS = /^[GC][A-Z2-7]{55}$/;

type EscrowAction = "release" | "refund" | "dispute" | "resolve";

interface PendingEscrowTransaction {
  escrowId: string;
  action: EscrowAction | "create";
  intent: TransactionIntent;
}

export default function Escrows({
  api,
  merchant,
  assets,
  session,
}: {
  api: WPayApi;
  merchant: MerchantRecord;
  assets?: AssetCatalogue;
  session: Session;
}): React.ReactElement {
  const fallbackAssets = useAssetCatalogue(api);
  const catalogue = assets ?? fallbackAssets;
  const [payerAddress, setPayerAddress] = usePanelState(`m:${merchant.id}:escrows:payer`, "");
  const [payeeAddress, setPayeeAddress] = usePanelState(`m:${merchant.id}:escrows:payee`, "");
  const [arbiterAddress, setArbiterAddress] = usePanelState(`m:${merchant.id}:escrows:arbiter`, "");
  const [token, setToken] = usePanelState(`m:${merchant.id}:escrows:token`, "");
  const [amount, setAmount] = usePanelState(`m:${merchant.id}:escrows:amount`, "");
  const [releaseAt, setReleaseAt] = usePanelState(`m:${merchant.id}:escrows:releaseAt`, "");
  const [busy, setBusy] = useState(false);
  const [signing, setSigning] = useState(false);
  const [error, setError] = usePanelState<string | null>(`m:${merchant.id}:escrows:error`, null);
  const [notice, setNotice] = usePanelState<string | null>(`m:${merchant.id}:escrows:notice`, null);
  const [pending, setPending] = usePanelState<PendingEscrowTransaction | null>(
    `m:${merchant.id}:escrows:pending`,
    null,
  );
  const [selected, setSelected] = usePanelState<EscrowRecord | null>(
    `m:${merchant.id}:escrows:selected`,
    null,
  );

  const fetchPage = useCallback(
    (query: { cursor?: string; limit: number }) =>
      api.escrows.list({ merchantId: merchant.id, ...query }),
    [api, merchant.id],
  );
  const page = usePagination<EscrowRecord>(fetchPage, [api, merchant.id], { limit: 20 });

  const walletAddress = session.user?.stellarAddress ?? null;
  const role = session.user?.role ?? "USER";
  const staff = role === "ADMIN" || role === "OPERATOR";

  async function submitIntent(
    entry: PendingEscrowTransaction,
    rawIntent: TransactionIntent,
  ): Promise<void> {
    setSigning(true);
    setError(null);
    try {
      const address = await freighterAddress();
      const signedXdr = await signWithFreighter(
        rawIntent.xdr,
        rawIntent.networkPassphrase,
        address,
      );
      const result = await api.raw<{ hash: string; status: string }>(
        "POST",
        "/v1/transactions/submit",
        { xdr: signedXdr },
      );
      if (result.status !== "SUCCESS") {
        throw new Error(`transaction ${result.status.toLowerCase()} (${result.hash})`);
      }
      setNotice(
        entry.action === "create"
          ? `Escrow creation confirmed on chain: ${result.hash}`
          : `Escrow ${entry.action} confirmed on chain: ${result.hash}`,
      );
      setPending(null);
      page.refresh();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : `could not sign or submit the escrow ${entry.action} transaction`,
      );
    } finally {
      setSigning(false);
    }
  }

  async function create(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setError(null);
    setNotice(null);
    const releaseDate = new Date(releaseAt);
    if (!STELLAR_ADDRESS.test(payerAddress)) {
      setError("Payer address must be a valid Stellar account (G…) or contract (C…) address.");
      return;
    }
    if (!STELLAR_ADDRESS.test(payeeAddress)) {
      setError("Payee address must be a valid Stellar account (G…) or contract (C…) address.");
      return;
    }
    if (!STELLAR_ADDRESS.test(arbiterAddress)) {
      setError("Arbiter address must be a valid Stellar account (G…) or contract (C…) address.");
      return;
    }
    if (!STELLAR_ADDRESS.test(token)) {
      setError("Asset contract must be a valid Stellar token address.");
      return;
    }
    if (!/^\d+$/.test(amount) || BigInt(amount) <= 0n) {
      setError("Amount must be a positive integer number of stroops.");
      return;
    }
    if (!releaseAt || Number.isNaN(releaseDate.getTime()) || releaseDate.getTime() <= Date.now()) {
      setError("Release time must be a future date and time.");
      return;
    }
    setBusy(true);
    try {
      const response = await api.escrows.create({
        merchantId: merchant.id,
        payerAddress,
        payeeAddress,
        arbiterAddress,
        token,
        amount,
        releaseAt: releaseDate,
      });
      page.refresh();
      if (!response.transaction) {
        setNotice(
          "Escrow saved. On-chain escrow creation is not configured, so there is no transaction to sign yet.",
        );
        return;
      }
      const entry: PendingEscrowTransaction = {
        escrowId: response.escrow.id,
        action: "create",
        intent: response.transaction,
      };
      setPending(entry);
      setNotice("Escrow created. Sign the transaction to confirm it on chain.");
      setAmount("");
      await submitIntent(entry, response.transaction);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not create escrow");
    } finally {
      setBusy(false);
    }
  }

  async function requestAction(
    escrow: EscrowRecord,
    action: EscrowAction,
    releaseToPayee?: boolean,
  ): Promise<void> {
    setError(null);
    setNotice(null);
    try {
      const intent = await api.escrows.intent(escrow.id, action, releaseToPayee);
      const entry: PendingEscrowTransaction = { escrowId: escrow.id, action, intent };
      setPending(entry);
      setNotice(`Escrow ${action} transaction built. Review and sign it in your wallet.`);
      await submitIntent(entry, intent);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : `could not build escrow ${action}`);
    }
  }

  function canRelease(escrow: EscrowRecord): boolean {
    if (escrow.status !== "FUNDED") return false;
    const released = new Date(escrow.releaseAt).getTime() <= Date.now();
    return (
      walletAddress === escrow.payerAddress ||
      walletAddress === escrow.arbiterAddress ||
      (walletAddress === escrow.payeeAddress && released) ||
      staff
    );
  }

  function canRefund(escrow: EscrowRecord): boolean {
    if (escrow.status !== "FUNDED") return false;
    const released = new Date(escrow.releaseAt).getTime() <= Date.now();
    return (
      (walletAddress === escrow.payerAddress && !released) ||
      walletAddress === escrow.arbiterAddress ||
      staff
    );
  }

  function canDispute(escrow: EscrowRecord): boolean {
    if (escrow.status !== "FUNDED") return false;
    return (
      walletAddress === escrow.payerAddress ||
      walletAddress === escrow.payeeAddress ||
      staff
    );
  }

  function canResolve(escrow: EscrowRecord): boolean {
    return escrow.status === "DISPUTED" && (role === "OPERATOR" || role === "ADMIN");
  }

  return (
    <div className="wp-stack">
      <Card
        title="Create escrow"
        description="Lock funds for a payer and payee with an arbiter who can help settle disputes. Release and refund rules are enforced on chain."
      >
        <form onSubmit={create} className="wp-stack">
          <div className="wp-grid">
            <Field label="Payer address">
              <Input
                value={payerAddress}
                onChange={setPayerAddress}
                placeholder="G…"
                required
              />
            </Field>
            <Field label="Payee address">
              <Input
                value={payeeAddress}
                onChange={setPayeeAddress}
                placeholder="G…"
                required
              />
            </Field>
            <Field label="Arbiter address">
              <Input
                value={arbiterAddress}
                onChange={setArbiterAddress}
                placeholder="G…"
                required
              />
            </Field>
            <Field label="Asset contract">
              <Input
                value={token}
                onChange={setToken}
                placeholder="C… token contract id"
                required
              />
            </Field>
            <Field label="Amount (stroops)">
              <Input value={amount} onChange={setAmount} placeholder="10000000" required />
            </Field>
            <Field label="Release at">
              <Input
                value={releaseAt}
                onChange={setReleaseAt}
                type="datetime-local"
                required
              />
            </Field>
          </div>
          {token ? <AssetSummary asset={catalogue.resolve(token)} /> : null}
          {error ? <Alert tone="error">{error}</Alert> : null}
          {notice ? <Alert tone="success">{notice}</Alert> : null}
          <div className="wp-row">
            <Button type="submit" loading={busy || signing}>
              Create escrow
            </Button>
            {pending ? (
              <Button
                variant="secondary"
                loading={signing}
                onClick={() => void submitIntent(pending, pending.intent)}
              >
                Sign escrow transaction
              </Button>
            ) : null}
          </div>
        </form>
      </Card>

      <Card title="Escrows" description="Escrows where you are a payer, payee, arbiter or merchant owner.">
        {page.loading && page.items.length === 0 ? (
          <p className="wp-muted" role="status">
            Loading escrows…
          </p>
        ) : page.items.length === 0 ? (
          <EmptyState title="No escrows yet" />
        ) : (
          <TableRegion label="Escrows table" caption="Escrows visible to this account">
            <thead>
              <tr>
                <th scope="col">Status</th>
                <th scope="col">Amount</th>
                <th scope="col">Asset</th>
                <th scope="col">Parties</th>
                <th scope="col">Release at</th>
                <th scope="col">On-chain id</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {page.items.map((escrow) => {
                const asset = catalogue.resolve(escrow.token ?? "");
                return (
                  <tr key={escrow.id}>
                    <td>
                      <Badge tone={statusTone(escrow.status)}>{escrow.status}</Badge>
                    </td>
                    <td>{formatAssetAmount(escrow.amount, asset)}</td>
                    <td>
                      <AssetSummary asset={asset} />
                    </td>
                    <td>
                      <div className="wp-stack" style={{ gap: 2 }}>
                        <span className="wp-mono">Payer {escrow.payerAddress}</span>
                        <span className="wp-mono">Payee {escrow.payeeAddress}</span>
                        <span className="wp-mono">Arbiter {escrow.arbiterAddress}</span>
                      </div>
                    </td>
                    <td>{new Date(escrow.releaseAt).toLocaleString()}</td>
                    <td className="wp-mono">{escrow.contractEscrowId ?? "pending indexer"}</td>
                    <td>
                      <div className="wp-row">
                        <Button
                          small
                          variant="secondary"
                          onClick={() => setSelected(escrow)}
                        >
                          View
                        </Button>
                        {canRelease(escrow) ? (
                          <Button
                            small
                            loading={signing}
                            onClick={() => void requestAction(escrow, "release")}
                          >
                            Release
                          </Button>
                        ) : null}
                        {canRefund(escrow) ? (
                          <Button
                            small
                            variant="secondary"
                            loading={signing}
                            onClick={() => void requestAction(escrow, "refund")}
                          >
                            Refund
                          </Button>
                        ) : null}
                        {canDispute(escrow) ? (
                          <Button
                            small
                            variant="secondary"
                            loading={signing}
                            onClick={() => void requestAction(escrow, "dispute")}
                          >
                            Dispute
                          </Button>
                        ) : null}
                        {canResolve(escrow) ? (
                          <>
                            <Button
                              small
                              loading={signing}
                              onClick={() => void requestAction(escrow, "resolve", true)}
                            >
                              Resolve to payee
                            </Button>
                            <Button
                              small
                              variant="secondary"
                              loading={signing}
                              onClick={() => void requestAction(escrow, "resolve", false)}
                            >
                              Resolve to payer
                            </Button>
                          </>
                        ) : null}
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

      {selected ? (
        <Card title="Escrow details">
          <div className="wp-stack">
            <div className="wp-row">
              <Badge tone={statusTone(selected.status)}>{selected.status}</Badge>
              <span className="wp-mono">{selected.id}</span>
              <Button small variant="secondary" onClick={() => setSelected(null)}>
                Close details
              </Button>
            </div>
            <div>Merchant: {selected.merchantId}</div>
            <div>Payer: <span className="wp-mono">{selected.payerAddress}</span></div>
            <div>Payee: <span className="wp-mono">{selected.payeeAddress}</span></div>
            <div>Arbiter: <span className="wp-mono">{selected.arbiterAddress}</span></div>
            <div>
              Amount: {formatAssetAmount(selected.amount, catalogue.resolve(selected.token ?? ""))}{" "}
              <AssetSummary asset={catalogue.resolve(selected.token ?? "")} />
            </div>
            <div>Release at: {new Date(selected.releaseAt).toLocaleString()}</div>
            <div>On-chain escrow id: <span className="wp-mono">{selected.contractEscrowId ?? "pending indexer"}</span></div>
          </div>
        </Card>
      ) : null}
    </div>
  );
}
