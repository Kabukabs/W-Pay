"use client";

import { useCallback, useState } from "react";
import type { WPayApi } from "@wpay/sdk/api";
import type { TransactionIntent } from "@wpay/types";
import type { SettlementRow } from "../lib/types";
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
  Textarea,
  statusTone,
} from "@wpay/ui";
import { usePagination } from "@wpay/hooks";
import { useAssetCatalogue, formatAssetAmount, type AssetCatalogue } from "@wpay/hooks/assets";
import { usePanelState } from "@wpay/hooks/tabs";
import { TableRegion } from "../components/TableRegion";

export default function SettlementsPanel({
  api,
  assets,
  onIntent,
}: {
  api: WPayApi;
  assets?: AssetCatalogue;
  onIntent: (
    intent: TransactionIntent,
    description: string,
    after: () => Promise<void>,
  ) => void;
}): React.ReactElement {
  const fallbackAssets = useAssetCatalogue(api);
  const catalogue = assets ?? fallbackAssets;
  const [token, setToken] = usePanelState("a:settlements:token", "");
  const [periodStart, setPeriodStart] = usePanelState("a:settlements:periodStart", "");
  const [periodEnd, setPeriodEnd] = usePanelState("a:settlements:periodEnd", "");
  const [entries, setEntries] = usePanelState("a:settlements:entries", "");
  const [linkValues, setLinkValues] = usePanelState<Record<string, string>>(
    "a:settlements:linkValues",
    {},
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = usePanelState<string | null>("a:settlements:error", null);
  const [notice, setNotice] = usePanelState<string | null>("a:settlements:notice", null);

  const fetchPage = useCallback(
    (query: { cursor?: string; limit: number }) => api.settlements.list(query),
    [api],
  );
  const page = usePagination<SettlementRow>(fetchPage, [api], { limit: 20 });

  function parseEntries(): Array<{ payee: string; amount: string; merchantId?: string }> {
    return entries
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [payee, amount, merchantId] = line.split(",").map((part) => part.trim());
        if (!payee || !amount) throw new Error("each line must be payee,amount[,merchantId]");
        return { payee, amount, merchantId: merchantId || undefined };
      });
  }

  async function create(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await api.raw<{ window: SettlementRow; intent: TransactionIntent | null }>(
        "POST",
        "/v1/settlements/batches",
        {
          token,
          periodStart: new Date(periodStart).toISOString(),
          periodEnd: new Date(periodEnd).toISOString(),
          entries: parseEntries(),
        },
      );
      setNotice(
        result.intent
          ? "Settlement batch saved. Sign the window transaction to open it on chain."
          : "Settlement batch saved. Configure the settlement contract to open it on chain.",
      );
      if (result.intent) {
        onIntent(result.intent, "Open settlement window", async () => page.refresh());
      }
      page.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not create settlement batch");
    } finally {
      setBusy(false);
    }
  }

  async function link(id: string): Promise<void> {
    const windowId = (linkValues[id] ?? "").trim();
    if (!/^[1-9][0-9]*$/.test(windowId)) {
      setError("window id must be a positive integer");
      return;
    }
    try {
      await api.raw("POST", `/v1/settlements/${id}/link`, { windowId });
      setNotice(`Batch linked to on-chain window ${windowId}.`);
      page.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not link settlement window");
    }
  }

  async function buildIntents(id: string): Promise<void> {
    try {
      const result = await api.raw<{ windowIdOnChain: string | null; intents: TransactionIntent[] }>(
        "POST",
        `/v1/settlements/${id}/intents`,
      );
      if (result.intents.length === 0) {
        setNotice(
          "No transaction was built. Configure the settlement contract and an operator wallet first.",
        );
        return;
      }
      onIntent(
        result.intents[0]!,
        result.windowIdOnChain ? "Add settlement entry" : "Open settlement window",
        async () => page.refresh(),
      );
      if (result.intents.length > 1) {
        setNotice(
          `${result.intents.length} transactions are required for this batch. Sign them one at a time; reload after each confirmation.`,
        );
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not build settlement intents");
    }
  }

  async function execute(id: string): Promise<void> {
    if (!window.confirm("Execute this settlement window? Funds will move on-chain.")) {
      return;
    }
    try {
      const result = await api.raw<{ intent: TransactionIntent | null }>(
        "POST",
        `/v1/settlements/${id}/execute-intent`,
      );
      if (!result.intent) {
        setNotice("Settlement execution is not available; configure the settlement contract.");
        return;
      }
      onIntent(result.intent, "Execute settlement window", async () => page.refresh());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not build execution intent");
    }
  }

  async function cancel(id: string): Promise<void> {
    if (!window.confirm("Cancel this settlement window? It will no longer be executable.")) {
      return;
    }
    try {
      const result = await api.raw<{ intent: TransactionIntent | null }>(
        "POST",
        `/v1/settlements/${id}/cancel-intent`,
      );
      if (!result.intent) {
        setNotice("Settlement cancellation is not available; configure the settlement contract.");
        return;
      }
      onIntent(result.intent, "Cancel settlement window", async () => page.refresh());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not build cancellation intent");
    }
  }

  return (
    <div className="wp-stack">
      <Card
        title="Open settlement batch"
        description="Entries must pay each merchant's settlement address. Amounts are in stroops."
      >
        <form onSubmit={create} className="wp-stack">
          <div className="wp-grid">
            <Field label="Asset contract">
              <Input value={token} onChange={setToken} placeholder="C… token contract" required />
            </Field>
            <Field label="Period start">
              <Input value={periodStart} onChange={setPeriodStart} type="datetime-local" required />
            </Field>
            <Field label="Period end">
              <Input value={periodEnd} onChange={setPeriodEnd} type="datetime-local" required />
            </Field>
          </div>
          <Field
            label="Entries"
            hint="One per line: payee,amount[,merchantId]. The payee must equal the merchant settlement address."
          >
            <Textarea
              value={entries}
              onChange={setEntries}
              rows={4}
              placeholder={"G…,1000000,merchant_id"}
            />
          </Field>
          {error ? <Alert tone="error">{error}</Alert> : null}
          {notice ? <Alert tone="success">{notice}</Alert> : null}
          <Button type="submit" loading={busy}>
            Create batch
          </Button>
        </form>
      </Card>

      <Card title="Settlement windows">
        {page.loading && page.items.length === 0 ? (
          <p className="wp-muted" role="status">
            Loading settlement windows…
          </p>
        ) : page.items.length === 0 ? (
          <EmptyState title="No settlement windows" />
        ) : (
          <TableRegion label="Settlement windows table" caption="Settlement batches and their state">
            <thead>
              <tr>
                <th scope="col">Token</th>
                <th scope="col">Period</th>
                <th scope="col">Total</th>
                <th scope="col">Status</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {page.items.map((row) => {
                const asset = catalogue.resolve(row.token ?? "");
                return (
                  <tr key={row.id}>
                    <td>
                      <AssetSummary asset={asset} />
                    </td>
                    <td>
                      {new Date(row.periodStart).toLocaleDateString()} –{" "}
                      {new Date(row.periodEnd).toLocaleDateString()}
                    </td>
                    <td>{formatAssetAmount(row.total, asset)}</td>
                    <td>
                      <Badge tone={statusTone(row.status)}>{row.status}</Badge>
                    </td>
                    <td>
                      <div className="wp-stack" style={{ gap: 6 }}>
                        <div className="wp-row">
                          <Input
                            value={linkValues[row.id] ?? ""}
                            onChange={(value) =>
                              setLinkValues((current) => ({ ...current, [row.id]: value }))
                            }
                            placeholder="window id"
                            ariaLabel="Window id"
                          />
                          <Button small variant="secondary" onClick={() => void link(row.id)}>
                            Link
                          </Button>
                        </div>
                        <div className="wp-row">
                          <Button small onClick={() => void buildIntents(row.id)}>
                            Build intents
                          </Button>
                          {row.status === "CLOSED" ? (
                            <Button small onClick={() => void execute(row.id)}>
                              Execute
                            </Button>
                          ) : null}
                          {row.status !== "EXECUTED" ? (
                            <Button small variant="danger" onClick={() => void cancel(row.id)}>
                              Cancel
                            </Button>
                          ) : null}
                        </div>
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
    </div>
  );
}
