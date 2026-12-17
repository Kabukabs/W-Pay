"use client";

import { useCallback, useEffect, useState } from "react";
import type { WPayApi } from "@wpay/sdk/api";
import type { TransactionIntent, UserRole } from "@wpay/types";
import type { TreasuryOverview } from "../lib/types";
import { Alert, Button, Card, Field, Input, Stat } from "@wpay/ui";
import { formatAmount } from "@wpay/hooks/format";
import { usePanelState } from "@wpay/hooks/tabs";
import { adminCapabilities, adminOnlyReason, treasuryWithdrawDisabled } from "../lib/permissions";

export default function TreasuryPanel({
  api,
  role,
  onIntent,
}: {
  api: WPayApi;
  role?: UserRole | string | null;
  onIntent: (intent: TransactionIntent, after: () => Promise<void>) => void;
}): React.ReactElement {
  const canWithdraw = adminCapabilities(role).treasuryWithdrawal;
  const [overview, setOverview] = usePanelState<TreasuryOverview | null>("a:treasury:overview", null);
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
  }, [api]);

  useEffect(() => {
    void reload();
  }, [reload]);

  async function withdraw(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (!canWithdraw) {
      setError(adminOnlyReason("Treasury withdrawals", role));
      return;
    }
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
          <div className="admin-grid">
            <Stat label="Fee revenue" value={formatAmount(overview.feeRevenue)} />
            <Stat label="Gross volume" value={formatAmount(overview.grossVolume)} />
            <Stat label="Refunded" value={formatAmount(overview.refundedVolume)} />
            <Stat label="Payments" value={overview.paymentCount} />
            <Stat
              label="Vault"
              value={overview.vaultConfigured ? "configured" : "not configured"}
            />
          </div>
        ) : (
          <p className="wp-muted">Loading treasury state…</p>
        )}
      </Card>

      <Card
        title="Withdraw fees"
        description="Only ADMIN accounts with a linked Stellar wallet can build a withdrawal. The API never signs it."
      >
        {!canWithdraw ? (
          <div id="treasury-admin-only" style={{ marginBottom: 12 }}>
            <Alert tone="info">
              {adminOnlyReason("Treasury withdrawals", role)} Treasury overview data remains
              available to OPERATOR accounts.
            </Alert>
          </div>
        ) : null}
        <form onSubmit={withdraw} className="wp-stack">
          <Field label="Asset contract">
            <Input
              value={token}
              onChange={setToken}
              placeholder="C… token contract"
              required
              disabled={!canWithdraw}
            />
          </Field>
          <Field label="Destination">
            <Input
              value={to}
              onChange={setTo}
              placeholder="G… destination"
              required
              disabled={!canWithdraw}
            />
          </Field>
          <Field label="Amount (stroops)">
            <Input
              value={amount}
              onChange={setAmount}
              placeholder="1000000"
              required
              disabled={!canWithdraw}
            />
          </Field>
          <Button
            type="submit"
            loading={busy}
            disabled={treasuryWithdrawDisabled(role, overview?.vaultConfigured)}
            title={canWithdraw ? undefined : adminOnlyReason("Treasury withdrawals", role)}
            ariaDescribedBy={canWithdraw ? undefined : "treasury-admin-only"}
          >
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

