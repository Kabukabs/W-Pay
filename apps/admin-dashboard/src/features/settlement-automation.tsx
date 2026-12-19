"use client";

import { useCallback, useEffect, useState } from "react";
import type {
  SettlementAutomationRecord,
  SettlementAutomationStatus,
  WPayApi,
} from "@wpay/sdk/api";
import type { UserRole } from "@wpay/types";
import { Alert, Badge, Button, Card, EmptyState, Stat, statusTone } from "@wpay/ui";
import { formatAmount } from "@wpay/hooks/format";
import { usePanelState } from "@wpay/hooks/tabs";
import { adminCapabilities, adminOnlyReason } from "../lib/permissions";
import { isRetryableBatch } from "../lib/operations";
import { TableRegion } from "../components/TableRegion";

function automationTone(mode: SettlementAutomationStatus["mode"]): "success" | "warning" | "neutral" {
  if (mode === "execute") return "success";
  if (mode === "prepare") return "warning";
  return "neutral";
}

function retryLabel(item: SettlementAutomationRecord): string {
  if (item.terminalAt) return `parked ${new Date(item.terminalAt).toLocaleString()}`;
  if (item.nextAttemptAt) return new Date(item.nextAttemptAt).toLocaleString();
  return "—";
}

export default function SettlementAutomationPanel({
  api,
  role,
  refreshKey = 0,
  onMutated,
}: {
  api: WPayApi;
  role?: UserRole | string | null;
  refreshKey?: number;
  onMutated: () => void;
}): React.ReactElement {
  const capabilities = adminCapabilities(role);
  const canExecute = capabilities.settlementAutomationExecute;
  const canPrepare = capabilities.settlementAutomationPrepare;
  const canRetry = capabilities.settlementRetry;
  const [status, setStatus] = usePanelState<SettlementAutomationStatus | null>(
    "a:settlement-automation:status",
    null,
  );
  const [error, setError] = usePanelState<string | null>("a:settlement-automation:error", null);
  const [notice, setNotice] = usePanelState<string | null>("a:settlement-automation:notice", null);
  const [busy, setBusy] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setError(null);
    try {
      const next = await api.adminSettlements.automation(50);
      setStatus(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "failed to load settlement automation");
    }
  }, [api, setError, setStatus]);

  useEffect(() => {
    void reload();
  }, [reload, refreshKey]);

  async function run(execute: boolean): Promise<void> {
    if (busy) return;
    if (execute) {
      if (!canExecute) {
        setError(adminOnlyReason("Signed settlement execution", role));
        return;
      }
      if (
        !window.confirm(
          "Run settlement automation in execute mode? Execution signs on-chain transactions and moves merchant funds.",
        )
      ) {
        return;
      }
    } else if (!canPrepare) {
      setError(adminOnlyReason("Settlement automation runs", role));
      return;
    }
    setBusy(execute ? "execute" : "prepare");
    setError(null);
    setNotice(null);
    try {
      const result = await api.adminSettlements.run({ execute });
      onMutated();
      await reload();
      if (result.skipped) {
        setNotice(`Automation run skipped: ${result.skipped}.`);
      } else {
        const failed = result.execution.failed;
        setNotice(
          `Automation ${result.mode} run complete: ${result.batchesCreated} batch(es) created, ` +
            `${result.execution.executed}/${result.execution.attempted} executed` +
            `${failed ? `, ${failed} failed` : ""}.`,
        );
      }
      if (result.errors.length > 0) {
        setError(`Automation reported errors: ${result.errors.join("; ")}`);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not run settlement automation");
    } finally {
      setBusy(null);
    }
  }

  async function retry(id: string): Promise<void> {
    if (busy) return;
    if (!canRetry) {
      setError(adminOnlyReason("Settlement retry", role));
      return;
    }
    if (
      !window.confirm(
        "Retry this failed settlement batch? Its backoff and parked state will be cleared so the automation worker can attempt it again.",
      )
    ) {
      return;
    }
    setBusy(`retry:${id}`);
    setError(null);
    setNotice(null);
    try {
      const result = await api.adminSettlements.retry(id);
      onMutated();
      await reload();
      setNotice(
        `Batch ${id} queued for retry. Next attempt at ${new Date(result.nextAttemptAt).toLocaleString()}.`,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not retry settlement batch");
    } finally {
      setBusy(null);
    }
  }

  const items = status?.items ?? [];

  return (
    <Card
      title="Settlement automation"
      description="Automatic batch worker state, manual runs, failed batches and retry backoff."
    >
      {error ? <Alert tone="error">{error}</Alert> : null}
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      {!canExecute || !canRetry ? (
        <div style={{ marginBottom: 12 }}>
          <Alert tone="info">
            {adminOnlyReason("Signed settlement execution and batch retries", role)} Prepare runs,
            automation status and reconciliation remain available to OPERATOR accounts.
          </Alert>
        </div>
      ) : null}

      <div className="admin-grid" style={{ marginBottom: 12 }}>
        <Stat
          label="Automation mode"
          value={
            status ? (
              <Badge tone={automationTone(status.mode)}>{status.mode}</Badge>
            ) : (
              "…"
            )
          }
        />
        <Stat
          label="Executor"
          value={status ? (status.executorAvailable ? "available" : "unavailable") : "…"}
        />
        <Stat
          label="Operator address"
          value={status?.operatorAddress ? `${status.operatorAddress.slice(0, 8)}…` : "not set"}
        />
      </div>

      <div className="wp-row" style={{ marginBottom: 12, flexWrap: "wrap" }}>
        <Button
          small
          variant="secondary"
          onClick={() => void run(false)}
          loading={busy === "prepare"}
          disabled={busy !== null || !canPrepare}
        >
          Run prepare pass
        </Button>
        <Button
          small
          variant="danger"
          onClick={() => void run(true)}
          loading={busy === "execute"}
          disabled={busy !== null || !canExecute}
          title={canExecute ? undefined : adminOnlyReason("Signed settlement execution", role)}
          ariaDescribedBy={canExecute ? undefined : "settlement-automation-admin-only"}
        >
          Run execute pass
        </Button>
        <Button small variant="secondary" onClick={() => void reload()} disabled={busy !== null}>
          Refresh automation
        </Button>
      </div>
      {!canExecute ? (
        <span id="settlement-automation-admin-only" className="wp-muted">
          Signed execution is restricted to ADMIN accounts.
        </span>
      ) : null}

      {status && status.mode === "off" ? (
        <Alert tone="info">
          Automation mode is off. A prepare pass returns a skipped summary until the worker is
          enabled on the API.
        </Alert>
      ) : null}

      {items.length === 0 ? (
        <EmptyState
          title="No automatic batches"
          description="Batches created by the settlement worker will appear here with attempts and retry timing."
        />
      ) : (
        <TableRegion label="Settlement automation table" caption="Recent automatic settlement batches">
          <thead>
            <tr>
              <th scope="col">Batch</th>
              <th scope="col">Token</th>
              <th scope="col">Status</th>
              <th scope="col">Total</th>
              <th scope="col">Attempts</th>
              <th scope="col">Last error</th>
              <th scope="col">Next retry</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => {
              const retryable = isRetryableBatch(item);
              return (
                <tr key={item.id}>
                  <td className="wp-mono">{item.id.slice(0, 12)}…</td>
                  <td className="wp-mono">{item.token.slice(0, 12)}…</td>
                  <td>
                    <Badge tone={statusTone(item.status)}>{item.status}</Badge>
                    {item.terminalAt ? (
                      <Badge tone="danger">parked</Badge>
                    ) : null}
                  </td>
                  <td>{formatAmount(item.total)}</td>
                  <td>{item.attempts}</td>
                  <td style={{ maxWidth: 240, overflowWrap: "anywhere" }}>
                    {item.lastError ?? "—"}
                    {item.lastAttemptAt ? (
                      <div className="wp-muted">
                        last attempt {new Date(item.lastAttemptAt).toLocaleString()}
                      </div>
                    ) : null}
                  </td>
                  <td>
                    {item.terminalAt ? (
                      <span className="wp-muted">
                        terminal: {new Date(item.terminalAt).toLocaleString()}
                      </span>
                    ) : (
                      retryLabel(item)
                    )}
                  </td>
                  <td>
                    {retryable ? (
                      <Button
                        small
                        variant="secondary"
                        onClick={() => void retry(item.id)}
                        loading={busy === `retry:${item.id}`}
                        disabled={busy !== null || !canRetry}
                        title={canRetry ? undefined : adminOnlyReason("Settlement retry", role)}
                        ariaDescribedBy={canRetry ? undefined : "settlement-retry-admin-only"}
                      >
                        Retry batch
                      </Button>
                    ) : (
                      <span className="wp-muted">—</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </TableRegion>
      )}
      {!canRetry ? (
        <span id="settlement-retry-admin-only" className="wp-muted">
          Batch retries are restricted to ADMIN accounts.
        </span>
      ) : null}
    </Card>
  );
}
