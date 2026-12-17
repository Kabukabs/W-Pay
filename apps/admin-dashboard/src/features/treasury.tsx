"use client";

import { useCallback, useEffect, useState } from "react";
import type { WPayApi } from "@wpay/sdk/api";
import type { TransactionIntent } from "@wpay/types";
import type { TreasuryOverview } from "../lib/types";
import { Alert, AssetSummary, Button, Card, Field, Input, Stat } from "@wpay/ui";
import { MIXED_ASSET_NOTICE, formatAssetAmount, useAssetCatalogue, type AssetCatalogue } from "@wpay/hooks/assets";
import { usePanelState } from "@wpay/hooks/tabs";

export default function TreasuryPanel({
  api,
  assets,
  onIntent,
}: {
  api: WPayApi;
  assets?: AssetCatalogue;
  onIntent: (intent: TransactionIntent, after: () => Promise<void>) => void;
}): React.ReactElement {
  const fallbackAssets = useAssetCatalogue(api);
  const catalogue = assets ?? fallbackAssets;
  const [overview, setOverview] = usePanelState<TreasuryOverview | null>(
    "a:treasury:overview",
    null,
  );
  const [token, setToken] = usePanelState("a:treasury:token", "");
  const [to, setTo] = usePanelState("a:treasury:to", "");
  const [amount, setAmount] = usePanelState("a:treasury:amount", "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = usePanelState<string | null>("a:treasury:error", null);

  const reload = useCallback(async () => {
    try {
      setOverview(await api.raw<TreasuryOverview>("GET", "/v1/treasury/overview"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "failed to load treasury");
    }
  }, [api, setOverview, setError]);

  useEffect(() => {
    void reload();
  }, [reload]);

  async function withdraw(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const intent = await api.raw<TransactionIntent>("POST", "/v1/treasury/withdraw-intent", {
        token,
        to,
        amount,
      });
      onIntent(intent, reload);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not build withdrawal");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="wp-stack">
      <Card title="Treasury" description="Fee revenue held by the treasury vault contract.">
        {error ? <Alert tone="error">{error}</Alert> : null}
        {overview ? (
          <>
            <Alert tone="info">{MIXED_ASSET_NOTICE}</Alert>
            <div className="admin-grid">
              <Stat label="Fee revenue" value={formatAssetAmount(overview.feeRevenue, null)} />
              <Stat label="Gross volume" value={formatAssetAmount(overview.grossVolume, null)} />
              <Stat label="Refunded" value={formatAssetAmount(overview.refundedVolume, null)} />
              <Stat label="Payments" value={overview.paymentCount} />
              <Stat
                label="Vault"
                value={overview.vaultConfigured ? "configured" : "not configured"}
              />
            </div>
          </>
        ) : (
          <p className="wp-muted">Loading treasury state…</p>
        )}
      </Card>

      <Card
        title="Withdraw fees"
        description="Only ADMIN accounts with a linked Stellar wallet can build a withdrawal. The API never signs it."
      >
        <form onSubmit={withdraw} className="wp-stack">
          <Field label="Asset contract">
            <Input value={token} onChange={setToken} placeholder="C… token contract" required />
          </Field>
          {token ? <AssetSummary asset={catalogue.resolve(token)} /> : null}
          <Field label="Destination">
            <Input value={to} onChange={setTo} placeholder="G… destination" required />
          </Field>
          <Field label="Amount (stroops)">
            <Input value={amount} onChange={setAmount} placeholder="1000000" required />
          </Field>
          <Button type="submit" loading={busy} disabled={!overview?.vaultConfigured}>
            Build withdrawal transaction
          </Button>
          {!overview?.vaultConfigured && overview ? (
            <Alert tone="error">CONTRACT_TREASURY_VAULT_ID is not configured on the API.</Alert>
          ) : null}
        </form>
      </Card>
    </div>
  );
}
