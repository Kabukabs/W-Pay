"use client";

import { useCallback, useEffect, useState } from "react";
import type {
  SettlementReconciliationRecord,
  SettlementReconciliationTokenReport,
  WPayApi,
} from "@wpay/sdk/api";
import { Alert, Badge, Button, Card, EmptyState, Field, Input, Stat, statusTone } from "@wpay/ui";
import { formatAmount } from "@wpay/hooks/format";
import { usePanelState } from "@wpay/hooks/tabs";
import { failingFlags, parseReconciliationFilters, settlementInvariantFlags } from "../lib/operations";
import { InvariantList } from "../components/InvariantList";
import { TableRegion } from "../components/TableRegion";

function TokenReconciliation({ report }: { report: SettlementReconciliationTokenReport }): React.ReactElement {
  const flags = settlementInvariantFlags(report.invariants);
  const failures = failingFlags(flags);
  const windowStatuses = Object.values(report.windows.byStatus);
  return (
    <Card title={`Token ${report.token}`} description="Totals isolated to this asset.">
      <div className="wp-stack">
        {failures.length > 0 ? (
          <Alert tone="error">
            Invariant failures for this token:{" "}
            {failures.map((flag) => `${flag.label} (${flag.value})`).join("; ")}.
          </Alert>
        ) : null}
        <div className="admin-grid">
          <Stat label="Payments" value={report.payments.count} />
          <Stat label="Gross" value={formatAmount(report.payments.gross)} />
          <Stat label="Fees" value={formatAmount(report.payments.fees)} />
          <Stat label="Refunded" value={formatAmount(report.payments.refunded)} />
          <Stat label="Payable" value={formatAmount(report.payments.payable)} />
          <Stat label="Allocated" value={formatAmount(report.payments.allocated)} />
          <Stat label="Unallocated" value={formatAmount(report.payments.unallocated)} />
        </div>
        <div className="admin-grid">
          <Stat label="Treasury fees" value={formatAmount(report.treasury.feeRevenue)} />
          <Stat label="Treasury gross" value={formatAmount(report.treasury.grossVolume)} />
          <Stat label="Treasury refunded" value={formatAmount(report.treasury.refundedVolume)} />
        </div>
        <div className="admin-grid">
          <Stat label="Stale windows" value={report.windows.stale} />
          <Stat label="Failed windows" value={report.windows.failed} />
        </div>
        <div>
          <h3 className="wp-label">Window status</h3>
          {windowStatuses.length === 0 ? (
            <p className="wp-muted">No settlement windows for this token.</p>
          ) : (
            <div className="wp-row" style={{ flexWrap: "wrap" }}>
              {windowStatuses.map((windowStatus) => (
                <Badge key={windowStatus.status} tone={statusTone(windowStatus.status)}>
                  {windowStatus.status}: {windowStatus.count} · {formatAmount(windowStatus.total)}
                </Badge>
              ))}
            </div>
          )}
        </div>
        <div>
          <h3 className="wp-label">Invariants</h3>
          <InvariantList flags={flags} />
        </div>
        {report.merchants.length > 0 ? (
          <TableRegion
            label={`Reconciliation merchants table for ${report.token}`}
            caption={`Per-merchant reconciliation for ${report.token}`}
          >
            <thead>
              <tr>
                <th scope="col">Merchant</th>
                <th scope="col">Settlement address</th>
                <th scope="col">Payments</th>
                <th scope="col">Payable</th>
                <th scope="col">Allocated</th>
              </tr>
            </thead>
            <tbody>
              {report.merchants.map((merchant) => (
                <tr key={merchant.merchantId}>
                  <td>
                    {merchant.name}
                    <div className="wp-mono wp-muted">{merchant.merchantId}</div>
                  </td>
                  <td className="wp-mono">{merchant.settlementAddress.slice(0, 12)}…</td>
                  <td>{merchant.paymentCount}</td>
                  <td>{formatAmount(merchant.payable)}</td>
                  <td>{formatAmount(merchant.allocated)}</td>
                </tr>
              ))}
            </tbody>
          </TableRegion>
        ) : null}
      </div>
    </Card>
  );
}

export default function SettlementReconciliationPanel({
  api,
  refreshKey = 0,
}: {
  api: WPayApi;
  refreshKey?: number;
}): React.ReactElement {
  const [record, setRecord] = usePanelState<SettlementReconciliationRecord | null>(
    "a:settlement-reconciliation:record",
    null,
  );
  const [merchantId, setMerchantId] = usePanelState("a:settlement-reconciliation:merchantId", "");
  const [tokenInput, setTokenInput] = usePanelState("a:settlement-reconciliation:token", "");
  const [query, setQuery] = usePanelState<{ merchantId?: string; token?: string }>(
    "a:settlement-reconciliation:query",
    {},
  );
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [error, setError] = usePanelState<string | null>("a:settlement-reconciliation:error", null);
  const [loading, setLoading] = useState(false);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await api.adminSettlements.reconciliation(query);
      setRecord(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "failed to load reconciliation report");
    } finally {
      setLoading(false);
    }
  }, [api, query, setError, setRecord]);

  useEffect(() => {
    void reload();
  }, [reload, refreshKey]);

  function applyFilters(event: React.FormEvent): void {
    event.preventDefault();
    const parsed = parseReconciliationFilters({ merchantId, token: tokenInput });
    setTokenError(parsed.errors.token ?? null);
    if (parsed.errors.token) {
      setError(parsed.errors.token);
      return;
    }
    setError(null);
    setQuery(parsed.query);
  }

  const globalFlags = record ? settlementInvariantFlags(record.invariants) : [];
  const globalFailures = failingFlags(globalFlags);

  return (
    <Card
      title="Settlement reconciliation"
      description="Per-token payable and allocated totals, treasury fees, window status and invariant counters."
    >
      <form onSubmit={applyFilters} className="wp-stack" style={{ marginBottom: 16 }}>
        <div className="wp-grid">
          <Field label="Merchant filter">
            <Input
              value={merchantId}
              onChange={setMerchantId}
              placeholder="merchant id (optional)"
            />
          </Field>
          <Field label="Token filter" error={tokenError ?? undefined}>
            <Input
              value={tokenInput}
              onChange={setTokenInput}
              placeholder="C… token contract or native"
              invalid={Boolean(tokenError)}
            />
          </Field>
        </div>
        <div className="wp-row">
          <Button type="submit" loading={loading}>
            Load reconciliation
          </Button>
          <Button
            variant="secondary"
            onClick={() => void reload()}
            loading={loading}
            disabled={loading}
          >
            Refresh reconciliation
          </Button>
        </div>
      </form>

      {error ? <Alert tone="error">{error}</Alert> : null}
      {loading && !record ? (
        <p className="wp-muted" role="status">
          Loading reconciliation…
        </p>
      ) : null}
      {record ? (
        <div className="wp-stack">
          <div className="wp-row" style={{ flexWrap: "wrap" }}>
            <span className="wp-muted">
              Generated {new Date(record.generatedAt).toLocaleString()}
            </span>
            <Badge tone="neutral">mode {record.settings.mode}</Badge>
            <Badge tone={record.settings.executorAvailable ? "success" : "warning"}>
              executor {record.settings.executorAvailable ? "available" : "unavailable"}
            </Badge>
            {record.filters.merchantId ? (
              <Badge tone="neutral">merchant {record.filters.merchantId}</Badge>
            ) : null}
            {record.filters.token ? (
              <Badge tone="neutral">token {record.filters.token.slice(0, 12)}…</Badge>
            ) : null}
          </div>
          <div className="admin-grid">
            <Stat label="Hold hours" value={record.settings.holdHours} />
            <Stat label="Max entries" value={record.settings.maxEntries} />
            <Stat label="Retry minutes" value={record.settings.retryMinutes} />
            <Stat label="Alert minutes" value={record.settings.alertMinutes} />
          </div>
          {globalFailures.length > 0 ? (
            <Alert tone="error">
              Invariant failures detected:{" "}
              {globalFailures.map((flag) => `${flag.label} (${flag.value})`).join("; ")}.
            </Alert>
          ) : (
            <Alert tone="success">All reconciliation invariants are zero.</Alert>
          )}
          <div>
            <h3 className="wp-label">Global invariants</h3>
            <InvariantList flags={globalFlags} />
          </div>
          {record.tokens.length === 0 ? (
            <EmptyState
              title="No reconciliation data"
              description="No settled payments or settlement windows match these filters."
            />
          ) : (
            record.tokens.map((report) => (
              <TokenReconciliation key={report.token} report={report} />
            ))
          )}
        </div>
      ) : null}
    </Card>
  );
}
