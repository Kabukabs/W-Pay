"use client";

import { useCallback, useState } from "react";
import type { WPayApi } from "@wpay/sdk/api";
import type { RefundRecord } from "@wpay/types";
import {
  Alert,
  AssetSummary,
  Badge,
  Button,
  Card,
  EmptyState,
  PaginationControls,
  statusTone,
} from "@wpay/ui";
import { usePagination } from "@wpay/hooks";
import { useAssetCatalogue, formatAssetAmount, type AssetCatalogue } from "@wpay/hooks/assets";
import { freighterAddress, signWithFreighter } from "@wpay/hooks/freighter";
import { usePanelState } from "@wpay/hooks/tabs";
import { TableRegion } from "../components/TableRegion";

export default function Refunds({
  api,
  merchantId,
  assets,
}: {
  api: WPayApi;
  merchantId: string;
  assets?: AssetCatalogue;
}): React.ReactElement {
  const fallbackAssets = useAssetCatalogue(api);
  const catalogue = assets ?? fallbackAssets;
  const [error, setError] = usePanelState<string | null>(`m:${merchantId}:refunds:error`, null);
  const [notice, setNotice] = usePanelState<string | null>(`m:${merchantId}:refunds:notice`, null);
  const [wallet, setWallet] = usePanelState<string | null>(`m:${merchantId}:refunds:wallet`, null);
  const [approval, setApproval] = usePanelState<{
    xdr: string;
    networkPassphrase: string;
    refundId?: string;
  } | null>(`m:${merchantId}:refunds:approval`, null);
  const [submitted, setSubmitted] = usePanelState<string[]>(
    `m:${merchantId}:refunds:submitted`,
    [],
  );
  const [signing, setSigning] = useState(false);

  const fetchPage = useCallback(
    (query: { cursor?: string; limit: number }) => api.refunds.list({ merchantId, ...query }),
    [api, merchantId],
  );
  const page = usePagination<RefundRecord>(fetchPage, [api, merchantId], { limit: 20 });

  async function signApproval(next: {
    xdr: string;
    networkPassphrase: string;
    refundId?: string;
  }): Promise<void> {
    setSigning(true);
    setError(null);
    try {
      const address = wallet ?? (await freighterAddress());
      if (!wallet) setWallet(address);
      const signedXdr = await signWithFreighter(next.xdr, next.networkPassphrase, address);
      const result = await api.raw<{ hash: string; status: string }>(
        "POST",
        "/v1/transactions/submit",
        { xdr: signedXdr },
      );
      if (result.status !== "SUCCESS") {
        throw new Error(`transaction ${result.status.toLowerCase()} (${result.hash})`);
      }
      const refundId = next.refundId;
      if (refundId) {
        setSubmitted((previous) =>
          previous.includes(refundId) ? previous : [...previous, refundId],
        );
      }
      setNotice(`Refund approval confirmed on chain: ${result.hash}`);
      setApproval(null);
      page.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not sign the approval");
    } finally {
      setSigning(false);
    }
  }

  async function approve(id: string): Promise<void> {
    try {
      const response = await api.refunds.approveIntent(id);
      page.refresh();
      if (!response.transaction) {
        setNotice(
          "Approval recorded. The on-chain refund id is not indexed yet, so no transaction can be signed.",
        );
        return;
      }
      const next = {
        xdr: response.transaction.xdr,
        networkPassphrase: response.transaction.networkPassphrase,
        refundId: id,
      };
      setApproval(next);
      if (wallet) {
        await signApproval(next);
      } else {
        setNotice(
          "Approval recorded. Connect the settlement wallet, then sign the approval transaction.",
        );
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not approve refund");
    }
  }

  async function signRefundApproval(id: string): Promise<void> {
    setError(null);
    try {
      const response = await api.refunds.approveTransaction(id);
      const next = {
        xdr: response.transaction.xdr,
        networkPassphrase: response.transaction.networkPassphrase,
        refundId: id,
      };
      setApproval(next);
      if (wallet) {
        await signApproval(next);
      } else {
        setNotice("Connect the settlement wallet, then sign the approval transaction.");
      }
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "could not build the approval transaction",
      );
    }
  }

  async function reject(id: string): Promise<void> {
    if (!window.confirm("Reject this refund request? This cannot be undone.")) {
      return;
    }
    try {
      await api.refunds.reject(id, "declined by merchant");
      page.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not reject refund");
    }
  }

  async function connect(): Promise<void> {
    try {
      setWallet(await freighterAddress());
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not connect wallet");
    }
  }

  return (
    <Card title="Refund requests">
      {error ? <Alert tone="error">{error}</Alert> : null}
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      <div className="wp-row" style={{ marginBottom: 12 }}>
        {wallet ? (
          <span className="wp-mono">
            Settlement wallet {wallet.slice(0, 8)}…{wallet.slice(-6)}
          </span>
        ) : (
          <Button small variant="secondary" onClick={() => void connect()}>
            Connect settlement wallet
          </Button>
        )}
        {approval ? (
          <Button small loading={signing} onClick={() => void signApproval(approval)}>
            Sign approval transaction
          </Button>
        ) : null}
      </div>
      {page.loading && page.items.length === 0 ? (
        <p className="wp-muted" role="status">
          Loading refunds…
        </p>
      ) : page.items.length === 0 ? (
        <EmptyState title="No refund requests" />
      ) : (
        <TableRegion label="Refund requests table" caption="Refund requests for this merchant">
          <thead>
            <tr>
              <th scope="col">Amount</th>
              <th scope="col">Asset</th>
              <th scope="col">Reason</th>
              <th scope="col">Status</th>
              <th scope="col">Requested</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {page.items.map((refund) => {
              const asset = catalogue.resolve(refund.token ?? "");
              return (
                <tr key={refund.id}>
                  <td>{formatAssetAmount(refund.amount, asset)}</td>
                  <td>
                    <AssetSummary asset={asset} />
                  </td>
                  <td>{refund.reason}</td>
                  <td>
                    <Badge tone={statusTone(refund.status)}>{refund.status}</Badge>
                  </td>
                  <td>{new Date(refund.createdAt).toLocaleDateString()}</td>
                  <td className="wp-row">
                    {refund.status === "PENDING" ? (
                      <>
                        <Button small onClick={() => void approve(refund.id)}>
                          Approve
                        </Button>
                        <Button small variant="secondary" onClick={() => void reject(refund.id)}>
                          Reject
                        </Button>
                      </>
                    ) : null}
                    {refund.status === "APPROVED" &&
                    refund.contractRefundId &&
                    !submitted.includes(refund.id) ? (
                      <Button
                        small
                        variant="secondary"
                        onClick={() => void signRefundApproval(refund.id)}
                      >
                        Sign approval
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
  );
}
