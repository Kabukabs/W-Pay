"use client";

import { useState } from "react";
import type { IndexerReplayInput, ReplayResult, WPayApi } from "@wpay/sdk/api";
import type { UserRole } from "@wpay/types";
import { Alert, Button, Card, Field, Input, Select, Stat } from "@wpay/ui";
import { usePanelState } from "@wpay/hooks/tabs";
import { adminCapabilities, adminOnlyReason } from "../lib/permissions";
import { parseReplayInput, type ReplayFormErrors } from "../lib/operations";

export default function IndexerReplayPanel({
  api,
  role,
  contracts = [],
  onReplayed,
}: {
  api: WPayApi;
  role?: UserRole | string | null;
  contracts?: string[];
  onReplayed: () => void;
}): React.ReactElement {
  const canReplay = adminCapabilities(role).indexerReplay;
  const [contract, setContract] = usePanelState("a:indexer:replay:contract", "");
  const [fromLedger, setFromLedger] = usePanelState("a:indexer:replay:fromLedger", "");
  const [maxPages, setMaxPages] = usePanelState("a:indexer:replay:maxPages", "10");
  const [lastInput, setLastInput] = usePanelState<{ contract: string; maxPages: number } | null>(
    "a:indexer:replay:lastInput",
    null,
  );
  const [result, setResult] = usePanelState<ReplayResult | null>("a:indexer:replay:result", null);
  const [error, setError] = usePanelState<string | null>("a:indexer:replay:error", null);
  const [notice, setNotice] = usePanelState<string | null>("a:indexer:replay:notice", null);
  const [fieldErrors, setFieldErrors] = useState<ReplayFormErrors>({});
  const [busy, setBusy] = useState(false);

  function confirmAndRun(input: IndexerReplayInput): boolean {
    const scope =
      input.fromLedger !== undefined
        ? `This resets the ${input.contract} checkpoint to ledger ${input.fromLedger}.`
        : `This continues from the stored ${input.contract} checkpoint.`;
    return window.confirm(
      `Replay indexed history? ${scope} Replay mutates indexed state, is bounded to ${input.maxPages ?? 10} page(s) and is written to the audit log.`,
    );
  }

  async function runReplay(input: IndexerReplayInput): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const replayResult = await api.admin.indexerReplay(input);
      setResult(replayResult);
      setLastInput({ contract: input.contract, maxPages: input.maxPages ?? 10 });
      onReplayed();
      setNotice(
        `Replay processed ${replayResult.pages} page(s): ${replayResult.fetched} fetched, ` +
          `${replayResult.inserted} inserted, ${replayResult.skipped} skipped, ${replayResult.failed} failed.`,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not replay indexer history");
    } finally {
      setBusy(false);
    }
  }

  function submit(event: React.FormEvent): void {
    event.preventDefault();
    if (!canReplay) {
      setError(adminOnlyReason("Indexer replay", role));
      return;
    }
    const parsed = parseReplayInput({ contract, fromLedger, maxPages }, contracts);
    setFieldErrors(parsed.errors);
    if (!parsed.input) {
      setError("Fix the replay form errors before submitting.");
      return;
    }
    if (!confirmAndRun(parsed.input)) {
      setNotice("Replay cancelled. No checkpoint was changed.");
      return;
    }
    void runReplay(parsed.input);
  }

  function continueReplay(): void {
    if (!canReplay) {
      setError(adminOnlyReason("Indexer replay", role));
      return;
    }
    if (!lastInput) return;
    // Omitting fromLedger resumes from the persisted checkpoint after a
    // bounded replay instead of rewinding it again.
    const input: IndexerReplayInput = {
      contract: lastInput.contract,
      maxPages: lastInput.maxPages,
    };
    if (!confirmAndRun(input)) {
      setNotice("Replay cancelled. No checkpoint was changed.");
      return;
    }
    void runReplay(input);
  }

  return (
    <Card
      title="Indexer replay"
      description="Reset a contract checkpoint and replay a bounded page range. Requires ADMIN; every run is audit-logged."
    >
      {!canReplay ? (
        <div id="indexer-replay-admin-only" style={{ marginBottom: 12 }}>
          <Alert tone="info">
            {adminOnlyReason("Indexer replay", role)} Indexer status, consistency reports and
            failure resolution remain available to OPERATOR accounts.
          </Alert>
        </div>
      ) : null}
      {error ? <Alert tone="error">{error}</Alert> : null}
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      <form onSubmit={submit} className="wp-stack" noValidate>
        <div className="wp-grid">
          <Field label="Contract" error={fieldErrors.contract}>
            {contracts.length > 0 ? (
              <Select
                value={contract}
                onChange={setContract}
                disabled={!canReplay}
                options={[
                  { value: "", label: "Select a contract" },
                  ...contracts.map((name) => ({ value: name, label: name })),
                ]}
              />
            ) : (
              <Input
                value={contract}
                onChange={setContract}
                placeholder="paymentRouter"
                disabled={!canReplay}
              />
            )}
          </Field>
          <Field
            label="From ledger (optional)"
            hint="Leave empty to resume from the current checkpoint."
            error={fieldErrors.fromLedger}
          >
            <Input
              value={fromLedger}
              onChange={setFromLedger}
              type="number"
              min="0"
              step="1"
              placeholder="e.g. 5698164"
              disabled={!canReplay}
              invalid={Boolean(fieldErrors.fromLedger)}
            />
          </Field>
          <Field
            label="Max pages"
            hint="Between 1 and 50 per run."
            error={fieldErrors.maxPages}
          >
            <Input
              value={maxPages}
              onChange={setMaxPages}
              type="number"
              min="1"
              max="50"
              step="1"
              required
              disabled={!canReplay}
              invalid={Boolean(fieldErrors.maxPages)}
            />
          </Field>
        </div>
        <div className="wp-row">
          <Button
            type="submit"
            variant="danger"
            loading={busy}
            disabled={!canReplay || busy}
            title={canReplay ? undefined : adminOnlyReason("Indexer replay", role)}
            ariaDescribedBy={canReplay ? undefined : "indexer-replay-admin-only"}
          >
            Run replay
          </Button>
        </div>
      </form>

      {result ? (
        <div className="wp-stack" style={{ marginTop: 16 }}>
          <h3 className="wp-label">Last replay result</h3>
          <div className="admin-grid">
            <Stat label="Pages" value={result.pages} />
            <Stat label="Fetched" value={result.fetched} />
            <Stat label="Inserted" value={result.inserted} />
            <Stat label="Skipped" value={result.skipped} />
            <Stat label="Failed" value={result.failed} />
            <Stat label="Applied" value={result.applied} />
            <Stat label="Last ledger" value={result.lastLedger} />
            <Stat label="Done" value={result.done ? "true" : "false"} />
          </div>
          {result.done ? (
            <p className="wp-muted">Replay is complete.</p>
          ) : (
            <div className="wp-row" style={{ flexWrap: "wrap" }}>
              <span className="wp-muted">
                Replay is not complete. Continue to process the next bounded pages from the saved
                checkpoint.
              </span>
              <Button
                variant="secondary"
                loading={busy}
                disabled={!canReplay || busy || !lastInput}
                onClick={() => continueReplay()}
                title={canReplay ? undefined : adminOnlyReason("Indexer replay", role)}
                ariaDescribedBy={canReplay ? undefined : "indexer-replay-admin-only"}
              >
                Continue replay
              </Button>
            </div>
          )}
        </div>
      ) : null}
    </Card>
  );
}
