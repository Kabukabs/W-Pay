"use client";

import { useCallback, useEffect, useState } from "react";
import type { ConsistencyReport, WPayApi } from "@wpay/sdk/api";
import { Alert, Badge, Button, Card, EmptyState, Stat } from "@wpay/ui";
import { usePanelState } from "@wpay/hooks/tabs";
import { consistencyInvariantFlags, failingFlags } from "../lib/operations";
import { InvariantList } from "../components/InvariantList";
import { TableRegion } from "../components/TableRegion";

export default function IndexerConsistencyPanel({
  api,
  refreshKey = 0,
}: {
  api: WPayApi;
  refreshKey?: number;
}): React.ReactElement {
  const [report, setReport] = usePanelState<ConsistencyReport | null>(
    "a:indexer:consistency:report",
    null,
  );
  const [error, setError] = usePanelState<string | null>("a:indexer:consistency:error", null);
  const [loading, setLoading] = useState(false);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await api.admin.indexerConsistency();
      setReport(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "failed to load indexer consistency");
    } finally {
      setLoading(false);
    }
  }, [api, setError, setReport]);

  useEffect(() => {
    void reload();
  }, [reload, refreshKey]);

  const flags = report ? consistencyInvariantFlags(report.invariants) : [];
  const failures = failingFlags(flags);
  const staleContracts = report ? report.contracts.filter((contract) => contract.stale) : [];

  return (
    <Card
      title="Indexer consistency"
      description="Stale checkpoints, unresolved failures, projection invariants and ledger lag."
    >
      <div className="wp-row" style={{ marginBottom: 12 }}>
        <Button
          small
          variant="secondary"
          onClick={() => void reload()}
          loading={loading}
          disabled={loading}
        >
          Refresh consistency
        </Button>
        {report ? (
          <Badge tone={report.ok ? "success" : "danger"}>
            {report.ok ? "OK" : "Degraded"}
          </Badge>
        ) : null}
      </div>
      {error ? <Alert tone="error">{error}</Alert> : null}
      {loading && !report ? (
        <p className="wp-muted" role="status">
          Loading consistency report…
        </p>
      ) : null}
      {report ? (
        <div className="wp-stack">
          {report.ok ? (
            <Alert tone="success">Indexer consistency is OK.</Alert>
          ) : (
            <Alert tone="error">
              Indexer consistency is degraded.{" "}
              {staleContracts.length > 0
                ? `${staleContracts.length} stale checkpoint(s). `
                : ""}
              {report.failures.unresolved > 0
                ? `${report.failures.unresolved} unresolved failure(s). `
                : ""}
              {failures.length > 0
                ? `${failures.map((flag) => `${flag.label} (${flag.value})`).join("; ")}.`
                : ""}
            </Alert>
          )}
          <span className="wp-muted">
            Generated {new Date(report.generatedAt).toLocaleString()}
          </span>
          <div className="admin-grid">
            <Stat label="Stale checkpoints" value={staleContracts.length} />
            <Stat label="Unresolved failure count" value={report.failures.unresolved} />
            <Stat label="Indexed events" value={report.events.total} />
            <Stat label="Unresolved gaps" value={report.gaps.unresolved} />
          </div>

          <div>
            <h3 className="wp-label">Checkpoints</h3>
            {report.contracts.length === 0 ? (
              <EmptyState title="No checkpoints" description="No indexed contracts are reported yet." />
            ) : (
              <TableRegion label="Indexer consistency checkpoints table" caption="Contract checkpoints and lag">
                <thead>
                  <tr>
                    <th scope="col">Contract</th>
                    <th scope="col">Last ledger</th>
                    <th scope="col">Lag (minutes)</th>
                    <th scope="col">State</th>
                  </tr>
                </thead>
                <tbody>
                  {report.contracts.map((contract) => (
                    <tr key={contract.contractId}>
                      <td className="wp-mono">{contract.contractId.slice(0, 14)}…</td>
                      <td>{contract.lastLedger ?? "—"}</td>
                      <td>{contract.lagMinutes ?? "—"}</td>
                      <td>
                        <Badge tone={contract.stale ? "danger" : "success"}>
                          {contract.stale ? "Stale" : "Fresh"}
                        </Badge>
                        {!contract.configured ? <Badge tone="neutral">not configured</Badge> : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </TableRegion>
            )}
          </div>

          <div>
            <h3 className="wp-label">Failures and gaps</h3>
            <div className="admin-grid">
              <Stat
                label="Oldest unresolved failure"
                value={
                  report.failures.oldestUnresolvedAt
                    ? new Date(report.failures.oldestUnresolvedAt).toLocaleString()
                    : "—"
                }
              />
              <Stat label="Max failure attempts" value={report.failures.maxAttempts} />
              <Stat
                label="Oldest unresolved gap"
                value={
                  report.gaps.oldestDetectedAt
                    ? new Date(report.gaps.oldestDetectedAt).toLocaleString()
                    : "—"
                }
              />
            </div>
          </div>

          <div>
            <h3 className="wp-label">Projection invariants</h3>
            <InvariantList flags={flags} />
          </div>
        </div>
      ) : null}
    </Card>
  );
}
