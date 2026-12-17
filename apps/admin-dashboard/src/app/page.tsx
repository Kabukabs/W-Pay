"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useState } from "react";
import type { HealthStatus } from "@wpay/sdk/api";
import type { TransactionIntent } from "@wpay/types";
import { Alert, Badge, Brand, Button, Card, PageHeader, Spinner, Stat, Tabs } from "@wpay/ui";
import { useAssetCatalogue } from "@wpay/hooks/assets";
import { useSession } from "@wpay/hooks/session";
import { clearPanelState } from "@wpay/hooks/tabs";
import { LazyPanel, PanelLoading } from "../components/LazyPanel";
import Login from "../features/login";
import { ADMIN_TABS, type Tab } from "../lib/tabs";
import type { PendingIntent } from "../lib/types";

const MerchantsPanel = dynamic(() => import("../features/merchants"), {
  ssr: false,
  loading: () => <PanelLoading label="Merchants" />,
});
const AuditLogsPanel = dynamic(() => import("../features/audit-logs"), {
  ssr: false,
  loading: () => <PanelLoading label="Audit logs" />,
});
const IndexerPanel = dynamic(() => import("../features/indexer"), {
  ssr: false,
  loading: () => <PanelLoading label="Indexer" />,
});
const TreasuryPanel = dynamic(() => import("../features/treasury"), {
  ssr: false,
  loading: () => <PanelLoading label="Treasury" />,
});
const SettlementsPanel = dynamic(() => import("../features/settlements"), {
  ssr: false,
  loading: () => <PanelLoading label="Settlements" />,
});
const IntentSignerPanel = dynamic(() => import("../features/intent-signer"), {
  ssr: false,
  loading: () => <PanelLoading label="Transaction signer" />,
});

const TAB_OPTIONS = ADMIN_TABS.map((id) => ({
  id,
  label: id[0]!.toUpperCase() + id.slice(1),
}));

export default function AdminDashboard(): React.ReactElement {
  const session = useSession();
  const assets = useAssetCatalogue(session.api, Boolean(session.token));
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [tab, setTab] = useState<Tab>("merchants");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingIntent | null>(null);
  const [merchantsVersion, setMerchantsVersion] = useState(0);

  const isAdminRole = session.user?.role === "ADMIN" || session.user?.role === "OPERATOR";

  const loadHealth = useCallback(async () => {
    if (!session.token || !isAdminRole) return;
    try {
      setHealth(await session.api.health());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "failed to load admin data");
    }
  }, [isAdminRole, session.api, session.token]);

  useEffect(() => {
    void loadHealth();
    const timer = setInterval(() => void loadHealth(), 30_000);
    return () => clearInterval(timer);
  }, [loadHealth]);

  useEffect(() => {
    if (!session.restoring && session.token && session.user && !isAdminRole) {
      session.logout();
    }
  }, [isAdminRole, session.restoring, session.token, session.user, session.logout]);

  if (session.configError) {
    return (
      <main className="admin-shell">
        <Card title="Backend not configured">
          <Alert tone="error">{session.configError}</Alert>
        </Card>
      </main>
    );
  }

  if (session.restoring) {
    return (
      <main className="admin-shell">
        <Card title="Restoring session">
          <div className="wp-row">
            <Spinner />
            <span className="wp-muted">Checking your saved sign-in…</span>
          </div>
        </Card>
      </main>
    );
  }

  if (!session.token || !isAdminRole) {
    return <Login session={session} />;
  }

  const queueIntent = (
    intent: TransactionIntent,
    description: string,
    after?: () => void | Promise<void>,
  ): void => {
    setPending({ intent, description, after });
    setNotice(`${description} transaction built. Review and sign it with the operator wallet.`);
  };

  async function setStatus(id: string, action: "approve" | "suspend"): Promise<void> {
    setError(null);
    try {
      const result = await session.api.raw<{ transaction: TransactionIntent | null }>(
        "POST",
        `/v1/merchants/${id}/${action}`,
      );
      if (result.transaction) {
        queueIntent(result.transaction, `Merchant ${action}`, () => {
          setMerchantsVersion((value) => value + 1);
        });
      } else {
        setNotice(`Merchant ${action}d in the API. No on-chain registry is configured.`);
        setMerchantsVersion((value) => value + 1);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "action failed");
    }
  }

  async function emergency(action: "pause" | "unpause"): Promise<void> {
    if (
      action === "pause" &&
      !window.confirm(
        "Pause all contracts? New payments, settlements and refunds will be blocked until unpaused.",
      )
    ) {
      return;
    }
    try {
      const transaction = await session.api.raw<TransactionIntent>("POST", `/v1/admin/${action}`);
      queueIntent(transaction, `Emergency ${action}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : `${action} failed`);
    }
  }

  return (
    <>
      <nav className="wp-nav">
        <div className="wp-nav-inner">
          <Brand />
          <div className="wp-row">
            <Badge tone="danger">ADMIN</Badge>
            <span className="wp-muted">{session.user?.email}</span>
            <Button
              small
              variant="secondary"
              onClick={() => {
                clearPanelState();
                session.logout();
              }}
            >
              Sign out
            </Button>
          </div>
        </div>
      </nav>

      <main className="admin-shell">
        <PageHeader
          title="Platform administration"
          description="Merchant onboarding, incident controls and indexed state."
          actions={
            <div className="wp-row">
              <Button variant="danger" onClick={() => void emergency("pause")}>
                Pause all
              </Button>
              <Button variant="secondary" onClick={() => void emergency("unpause")}>
                Unpause
              </Button>
            </div>
          }
        />

        {error ? <Alert tone="error">{error}</Alert> : null}
        {notice ? <Alert tone="success">{notice}</Alert> : null}

        <div className="wp-grid" style={{ marginBottom: 20 }}>
          <Stat
            label="API"
            value={health?.status ?? "…"}
            hint={health ? `uptime ${health.uptimeSeconds}s` : "loading"}
          />
          <Stat label="Database" value={health?.database ?? "…"} />
          <Stat label="Soroban" value={health?.soroban ?? "…"} />
          <Stat
            label="Contracts configured"
            value={health ? Object.keys(health.contracts).length : 0}
            hint="configured in this deployment"
          />
        </div>

        {assets.status === "error" ? (
          <Alert tone="error">
            Asset metadata could not be loaded
            {assets.error ? ` (${assets.error})` : ""}. Unresolved tokens are shown as unverified.
          </Alert>
        ) : null}

        {pending ? (
          <div style={{ marginBottom: 20 }}>
            <LazyPanel active>
              <IntentSignerPanel
                api={session.api}
                intent={pending.intent}
                description={pending.description}
                onSigned={(hash) => {
                  setNotice(`${pending.description} confirmed on chain: ${hash}`);
                  setPending(null);
                  void pending.after?.();
                }}
                onDismiss={() => setPending(null)}
              />
            </LazyPanel>
          </div>
        ) : null}

        <Tabs
          label="Admin sections"
          tabs={TAB_OPTIONS}
          value={tab}
          onChange={setTab}
          idPrefix="admin"
          className="admin-tabs"
          tabClassName="admin-tab"
        >
          {tab === "merchants" ? (
            <LazyPanel>
              <MerchantsPanel
                api={session.api}
                onStatus={setStatus}
                refreshKey={merchantsVersion}
              />
            </LazyPanel>
          ) : null}
          {tab === "audit" ? (
            <LazyPanel>
              <AuditLogsPanel api={session.api} />
            </LazyPanel>
          ) : null}
          {tab === "indexer" ? (
            <LazyPanel>
              <IndexerPanel api={session.api} />
            </LazyPanel>
          ) : null}
          {tab === "treasury" ? (
            <LazyPanel>
              <TreasuryPanel
                api={session.api}
                assets={assets}
                onIntent={(intent, after) => queueIntent(intent, "Treasury withdrawal", after)}
              />
            </LazyPanel>
          ) : null}
          {tab === "settlements" ? (
            <LazyPanel>
              <SettlementsPanel
                api={session.api}
                assets={assets}
                onIntent={(intent, description, after) => queueIntent(intent, description, after)}
              />
            </LazyPanel>
          ) : null}
        </Tabs>
      </main>
    </>
  );
}
