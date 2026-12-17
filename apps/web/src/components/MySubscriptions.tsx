"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { WPayApi } from "@wpay/sdk/api";
import type { SubscriptionRecord } from "@wpay/types";
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Spinner,
  statusTone,
} from "@wpay/ui";
import { formatAssetAmount } from "@wpay/hooks/assets";
import type { FreighterLike } from "@wpay/hooks/freighter";
import type { Session } from "@wpay/hooks/session";

export default function MySubscriptions({
  api,
  session,
}: {
  api: WPayApi;
  session: Session;
}): React.ReactElement | null {
  const [items, setItems] = useState<SubscriptionRecord[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const walletProvider = useRef<FreighterLike | null>(null);

  const token = session.token;
  const role = session.user?.role ?? "USER";
  const staff = role === "ADMIN" || role === "OPERATOR";
  const address = session.user?.stellarAddress ?? null;

  const load = useCallback(
    async (cursor?: string) => {
      if (!token) return;
      if (cursor) setLoadingMore(true);
      else setLoading(true);
      setError(null);
      try {
        const page = await api.subscriptions.list({ limit: 20, ...(cursor ? { cursor } : {}) });
        const filtered = staff
          ? page.items
          : page.items.filter((item) => Boolean(address) && item.subscriber === address);
        setItems((current) => {
          if (!cursor) return filtered;
          const seen = new Set(current.map((item) => item.id));
          return [...current, ...filtered.filter((item) => !seen.has(item.id))];
        });
        setNextCursor(page.nextCursor);
        setLoaded(true);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "failed to load subscriptions");
        setLoaded(true);
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [address, api, staff, token],
  );

  useEffect(() => {
    setItems([]);
    setNextCursor(null);
    setLoaded(false);
    void load();
  }, [load]);

  async function cancel(subscription: SubscriptionRecord): Promise<void> {
    setError(null);
    setNotice(null);
    setBusyId(subscription.id);
    try {
      const intent = await api.subscriptions.cancelIntent(subscription.id);
      const { connectFreighter, assertFreighterNetwork } = await import("@wpay/hooks/freighter");
      let walletApi = walletProvider.current;
      let signer = address;
      if (!walletApi || !signer) {
        const connected = await connectFreighter();
        walletProvider.current = connected.wallet;
        walletApi = connected.wallet;
        signer = connected.address;
      }
      await assertFreighterNetwork(intent.networkPassphrase, walletApi);
      const signed = await walletApi.signTransaction(intent.xdr, {
        networkPassphrase: intent.networkPassphrase,
        address: signer,
      });
      const submitted = await api.raw<{ hash: string; status: string }>(
        "POST",
        "/v1/transactions/submit",
        { xdr: signed.signedTxXdr },
      );
      if (submitted.status !== "SUCCESS") {
        throw new Error(
          `cancellation transaction ${submitted.status.toLowerCase()} (${submitted.hash})`,
        );
      }
      setNotice(`Subscription cancellation confirmed on chain: ${submitted.hash}`);
      await load();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "could not cancel subscription",
      );
    } finally {
      setBusyId(null);
    }
  }

  if (!token) return null;

  return (
    <div className="checkout-gap">
      <Card
        title="My subscriptions"
        description="Subscriptions linked to your signed-in account. Only your subscriptions are shown."
      >
        {error ? <Alert tone="error">{error}</Alert> : null}
        {notice ? <Alert tone="success">{notice}</Alert> : null}
        {loading && !loaded ? (
          <div className="wp-row" role="status">
            <Spinner />
            <span className="wp-muted">Loading your subscriptions…</span>
          </div>
        ) : items.length === 0 ? (
          <EmptyState
            title="No subscriptions yet"
            description="Open a merchant's subscription plan link to subscribe."
          />
        ) : (
          <div className="wp-table-wrap" role="region" tabIndex={0} aria-label="My subscriptions table">
            <table className="wp-table">
              <caption className="wp-sr-only">Subscriptions owned by the signed-in subscriber</caption>
              <thead>
                <tr>
                  <th scope="col">Plan</th>
                  <th scope="col">Subscriber</th>
                  <th scope="col">Prepaid</th>
                  <th scope="col">Cycles</th>
                  <th scope="col">Next due</th>
                  <th scope="col">Status</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {items.map((subscription) => (
                  <tr key={subscription.id}>
                    <td className="wp-mono">{subscription.planId}</td>
                    <td className="wp-mono">
                      {subscription.subscriber ? `${subscription.subscriber.slice(0, 10)}…` : "—"}
                    </td>
                    <td>{formatAssetAmount(subscription.prepaid, null)}</td>
                    <td>{subscription.cyclesCharged}</td>
                    <td>{new Date(subscription.nextDueAt).toLocaleDateString()}</td>
                    <td>
                      <Badge tone={statusTone(subscription.status)}>{subscription.status}</Badge>
                    </td>
                    <td>
                      {subscription.status === "ACTIVE" &&
                      (staff || subscription.subscriber === address) ? (
                        <Button
                          small
                          variant="secondary"
                          loading={busyId === subscription.id}
                          disabled={busyId !== null}
                          onClick={() => void cancel(subscription)}
                        >
                          Cancel subscription
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {nextCursor ? (
          <div className="wp-row" style={{ marginTop: 12 }}>
            <Button
              small
              variant="secondary"
              loading={loadingMore}
              disabled={loadingMore}
              onClick={() => void load(nextCursor)}
            >
              Load more
            </Button>
          </div>
        ) : null}
      </Card>
    </div>
  );
}
