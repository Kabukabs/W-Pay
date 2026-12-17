"use client";

import { useCallback, useState } from "react";
import type { WPayApi } from "@wpay/sdk/api";
import type {
  MerchantRecord,
  SubscriptionPlanRecord,
  SubscriptionRecord,
  TransactionIntent,
} from "@wpay/types";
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
import { freighterAddress, signWithFreighter } from "@wpay/hooks/freighter";
import { usePanelState } from "@wpay/hooks/tabs";
import { TableRegion } from "../components/TableRegion";

export default function Subscriptions({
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
  const [token, setToken] = usePanelState(`m:${merchant.id}:subscriptions:token`, "");
  const [amount, setAmount] = usePanelState(`m:${merchant.id}:subscriptions:amount`, "");
  const [intervalSecs, setIntervalSecs] = usePanelState(
    `m:${merchant.id}:subscriptions:intervalSecs`,
    "2592000",
  );
  const [busy, setBusy] = useState(false);
  const [signing, setSigning] = useState(false);
  const [intent, setIntent] = usePanelState<TransactionIntent | null>(
    `m:${merchant.id}:subscriptions:intent`,
    null,
  );
  const [error, setError] = usePanelState<string | null>(
    `m:${merchant.id}:subscriptions:error`,
    null,
  );
  const [notice, setNotice] = usePanelState<string | null>(
    `m:${merchant.id}:subscriptions:notice`,
    null,
  );

  const fetchPlans = useCallback(
    (query: { cursor?: string; limit: number }) =>
      api.subscriptions.listPlans(merchant.id, query),
    [api, merchant.id],
  );
  const fetchSubscriptions = useCallback(
    (query: { cursor?: string; limit: number }) =>
      api.subscriptions.list({ merchantId: merchant.id, ...query }),
    [api, merchant.id],
  );
  const plans = usePagination<SubscriptionPlanRecord>(fetchPlans, [api, merchant.id], { limit: 20 });
  const subscriptions = usePagination<SubscriptionRecord>(
    fetchSubscriptions,
    [api, merchant.id],
    { limit: 20 },
  );

  async function createPlan(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const plan = await api.subscriptions.createPlan({
        merchantId: merchant.id,
        token,
        amount,
        intervalSecs: Number(intervalSecs),
      });
      setIntent(plan.transaction);
      setNotice(
        plan.transaction
          ? "Plan saved. Sign the transaction to create it on chain; the indexer will link the on-chain plan id."
          : "Plan saved. Configure CONTRACT_SUBSCRIPTION_MANAGER_ID and a merchant registry id to create it on chain.",
      );
      setAmount("");
      plans.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not create plan");
    } finally {
      setBusy(false);
    }
  }

  async function signPlan(): Promise<void> {
    if (!intent) return;
    setSigning(true);
    setError(null);
    try {
      const address = await freighterAddress();
      const signedXdr = await signWithFreighter(intent.xdr, intent.networkPassphrase, address);
      const submitted = await api.raw<{ hash: string; status: string }>(
        "POST",
        "/v1/transactions/submit",
        { xdr: signedXdr },
      );
      if (submitted.status !== "SUCCESS") {
        throw new Error(`transaction ${submitted.status.toLowerCase()} (${submitted.hash})`);
      }
      setNotice(`Plan created on chain: ${submitted.hash}`);
      setIntent(null);
      plans.refresh();
      subscriptions.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not sign plan transaction");
    } finally {
      setSigning(false);
    }
  }

  return (
    <div className="wp-stack">
      <Card title="Create subscription plan">
        <form onSubmit={createPlan} className="wp-stack">
          <div className="wp-grid">
            <Field label="Asset contract">
              <Input value={token} onChange={setToken} placeholder="C… token contract" required />
            </Field>
            <Field label="Amount per cycle (stroops)">
              <Input value={amount} onChange={setAmount} placeholder="5000000" required />
            </Field>
            <Field label="Interval (seconds)">
              <Input
                value={intervalSecs}
                onChange={setIntervalSecs}
                type="number"
                min="60"
                required
              />
            </Field>
          </div>
          {error ? <Alert tone="error">{error}</Alert> : null}
          {notice ? <Alert tone="success">{notice}</Alert> : null}
          <div className="wp-row">
            <Button type="submit" loading={busy}>
              Save plan
            </Button>
            {intent ? (
              <Button variant="secondary" loading={signing} onClick={() => void signPlan()}>
                Sign plan transaction
              </Button>
            ) : null}
          </div>
        </form>
      </Card>

      <Card title="Plans">
        {plans.loading && plans.items.length === 0 ? (
          <p className="wp-muted" role="status">
            Loading plans…
          </p>
        ) : plans.items.length === 0 ? (
          <EmptyState title="No plans yet" />
        ) : (
          <TableRegion label="Subscription plans table" caption="Subscription plans for this merchant">
            <thead>
              <tr>
                <th scope="col">Amount</th>
                <th scope="col">Asset</th>
                <th scope="col">Interval</th>
                <th scope="col">On-chain id</th>
                <th scope="col">Active</th>
              </tr>
            </thead>
            <tbody>
              {plans.items.map((plan) => {
                const asset = catalogue.resolve(plan.token ?? "");
                return (
                  <tr key={plan.id}>
                    <td>{formatAssetAmount(plan.amount, asset)}</td>
                    <td>
                      <AssetSummary asset={asset} />
                    </td>
                    <td>{Math.round(plan.intervalSecs / 86_400)} days</td>
                    <td className="wp-mono">{plan.planIdOnChain ?? "pending indexer"}</td>
                    <td>
                      <Badge tone={plan.active ? "success" : "danger"}>
                        {plan.active ? "ACTIVE" : "INACTIVE"}
                      </Badge>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </TableRegion>
        )}
        <PaginationControls
          itemCount={plans.items.length}
          hasMore={plans.hasMore}
          loading={plans.loading}
          loadingMore={plans.loadingMore}
          error={plans.items.length > 0 || plans.loaded ? plans.error : null}
          onLoadMore={plans.loadMore}
          onRetry={plans.retry}
          onRefresh={plans.refresh}
        />
      </Card>

      <Card title="Subscriptions">
        {subscriptions.loading && subscriptions.items.length === 0 ? (
          <p className="wp-muted" role="status">
            Loading subscriptions…
          </p>
        ) : subscriptions.items.length === 0 ? (
          <EmptyState title="No subscribers yet" />
        ) : (
          <TableRegion
            label="Subscriptions table"
            caption="Subscriptions to this merchant's plans"
          >
            <thead>
              <tr>
                <th scope="col">Subscriber</th>
                <th scope="col">Prepaid</th>
                <th scope="col">Next due</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {subscriptions.items.map((subscription) => (
                <tr key={subscription.id}>
                  <td className="wp-mono">
                    {subscription.subscriber ? `${subscription.subscriber.slice(0, 10)}…` : "—"}
                  </td>
                  <td>{formatAssetAmount(subscription.prepaid, null)}</td>
                  <td>{new Date(subscription.nextDueAt).toLocaleDateString()}</td>
                  <td>
                    <Badge tone={statusTone(subscription.status)}>{subscription.status}</Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </TableRegion>
        )}
        <PaginationControls
          itemCount={subscriptions.items.length}
          hasMore={subscriptions.hasMore}
          loading={subscriptions.loading}
          loadingMore={subscriptions.loadingMore}
          error={subscriptions.items.length > 0 || subscriptions.loaded ? subscriptions.error : null}
          onLoadMore={subscriptions.loadMore}
          onRetry={subscriptions.retry}
          onRefresh={subscriptions.refresh}
        />
      </Card>
    </div>
  );
}
