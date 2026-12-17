"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MerchantRecord } from "@wpay/types";
import {
  Alert,
  Badge,
  Brand,
  Button,
  Card,
  PageHeader,
  Select,
  Spinner,
  Tabs,
  statusTone,
} from "@wpay/ui";
import { useAssetCatalogue } from "@wpay/hooks/assets";
import { useSession, type SessionUser } from "@wpay/hooks/session";
import { clearPanelState } from "@wpay/hooks/tabs";
import { LazyPanel, PanelLoading } from "../components/LazyPanel";
import Login from "../features/login";
import Onboarding from "../features/onboarding";
import { MERCHANT_TABS, type Tab } from "../lib/tabs";

const OverviewPanel = dynamic(() => import("../features/overview"), {
  ssr: false,
  loading: () => <PanelLoading label="Overview" />,
});
const PaymentsPanel = dynamic(() => import("../features/payments"), {
  ssr: false,
  loading: () => <PanelLoading label="Payments" />,
});
const InvoicesPanel = dynamic(() => import("../features/invoices"), {
  ssr: false,
  loading: () => <PanelLoading label="Invoices" />,
});
const PaymentLinksPanel = dynamic(() => import("../features/payment-links"), {
  ssr: false,
  loading: () => <PanelLoading label="Payment links" />,
});
const RefundsPanel = dynamic(() => import("../features/refunds"), {
  ssr: false,
  loading: () => <PanelLoading label="Refunds" />,
});
const SettlementsPanel = dynamic(() => import("../features/settlements"), {
  ssr: false,
  loading: () => <PanelLoading label="Settlements" />,
});
const SubscriptionsPanel = dynamic(() => import("../features/subscriptions"), {
  ssr: false,
  loading: () => <PanelLoading label="Subscriptions" />,
});
const EscrowsPanel = dynamic(() => import("../features/escrows"), {
  ssr: false,
  loading: () => <PanelLoading label="Escrows" />,
});
const SettingsPanel = dynamic(() => import("../features/settings"), {
  ssr: false,
  loading: () => <PanelLoading label="Settings" />,
});
const DevelopersPanel = dynamic(() => import("../features/developers"), {
  ssr: false,
  loading: () => <PanelLoading label="Developers" />,
});

const TAB_OPTIONS = MERCHANT_TABS.map((id) => ({
  id,
  label: id[0]!.toUpperCase() + id.slice(1),
}));

export default function MerchantDashboard(): React.ReactElement {
  const session = useSession();
  const assets = useAssetCatalogue(session.api, Boolean(session.token));
  const [merchants, setMerchants] = useState<MerchantRecord[]>([]);
  const [merchantId, setMerchantId] = useState<string>("");
  const [tab, setTab] = useState<Tab>("overview");
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const requestId = useRef(0);

  const merchant = useMemo(
    () => merchants.find((entry) => entry.id === merchantId) ?? null,
    [merchants, merchantId],
  );

  const loadMerchants = useCallback(async () => {
    if (!session.token) return;
    const id = ++requestId.current;
    setError(null);
    try {
      const user = await session.api.auth.me();
      session.setUser(user as SessionUser);
      const page = await session.api.merchants.list({ limit: 100 });
      if (id !== requestId.current) return;
      setMerchants(page.items);
      setMerchantId((current) => current || page.items[0]?.id || "");
    } catch (cause) {
      if (id !== requestId.current) return;
      setError(cause instanceof Error ? cause.message : "failed to load merchants");
    } finally {
      if (id === requestId.current) setLoaded(true);
    }
  }, [session.api, session.token]);

  useEffect(() => {
    void loadMerchants();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.token]);

  if (session.configError) {
    return (
      <main className="dash-shell">
        <Card title="Backend not configured">
          <Alert tone="error">{session.configError}</Alert>
        </Card>
      </main>
    );
  }

  if (session.restoring) {
    return (
      <main className="dash-shell">
        <Card title="Restoring session">
          <div className="wp-row">
            <Spinner />
            <span className="wp-muted">Checking your saved sign-in…</span>
          </div>
        </Card>
      </main>
    );
  }

  if (!session.token) {
    return <Login session={session} />;
  }

  return (
    <>
      <nav className="wp-nav">
        <div className="wp-nav-inner">
          <Brand />
          <div className="wp-row">
            <span className="wp-muted">{session.user?.email ?? "merchant"}</span>
            <Button
              variant="secondary"
              small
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

      <main className="dash-shell">
        <PageHeader
          title="Merchant operations"
          description="Live payments, settlements, and developer integrations from the W-Pay API."
          actions={
            merchants.length > 1 ? (
              <Select
                value={merchantId}
                onChange={setMerchantId}
                ariaLabel="Active merchant"
                options={merchants.map((entry) => ({ value: entry.id, label: entry.name }))}
              />
            ) : undefined
          }
        />

        {error ? <Alert tone="error">{error}</Alert> : null}

        {!loaded ? (
          <Card title="Loading merchant account…">
            <p className="wp-muted" role="status">
              Contacting the W-Pay API.
            </p>
          </Card>
        ) : merchant ? (
          <>
            <div className="wp-row" style={{ margin: "8px 0 20px" }}>
              <Badge tone={statusTone(merchant.status)}>{merchant.status}</Badge>
              <span className="wp-mono">{merchant.settlementAddress}</span>
              <Badge tone="neutral">{merchant.feeBps} bps fee</Badge>
              <Badge tone="neutral">
                {merchant.registryId ? `registry #${merchant.registryId}` : "not on chain"}
              </Badge>
            </div>

            {assets.status === "loading" ? (
              <Alert tone="info">Loading asset metadata…</Alert>
            ) : null}
            {assets.status === "error" ? (
              <Alert tone="error">
                Asset metadata could not be loaded
                {assets.error ? ` (${assets.error})` : ""}. Amounts fall back to 7 decimals and
                unresolved tokens are marked unverified.
              </Alert>
            ) : null}

            <Tabs
              label="Merchant sections"
              tabs={TAB_OPTIONS}
              value={tab}
              onChange={setTab}
              idPrefix="merchant"
              className="dash-tabs"
              tabClassName="dash-tab"
            >
              {tab === "overview" ? (
                <LazyPanel>
                  <OverviewPanel api={session.api} merchantId={merchant.id} />
                </LazyPanel>
              ) : null}
              {tab === "payments" ? (
                <LazyPanel>
                  <PaymentsPanel api={session.api} merchantId={merchant.id} assets={assets} />
                </LazyPanel>
              ) : null}
              {tab === "invoices" ? (
                <LazyPanel>
                  <InvoicesPanel api={session.api} merchant={merchant} assets={assets} />
                </LazyPanel>
              ) : null}
              {tab === "links" ? (
                <LazyPanel>
                  <PaymentLinksPanel api={session.api} merchant={merchant} assets={assets} />
                </LazyPanel>
              ) : null}
              {tab === "refunds" ? (
                <LazyPanel>
                  <RefundsPanel api={session.api} merchantId={merchant.id} assets={assets} />
                </LazyPanel>
              ) : null}
              {tab === "settlements" ? (
                <LazyPanel>
                  <SettlementsPanel api={session.api} merchantId={merchant.id} assets={assets} />
                </LazyPanel>
              ) : null}
              {tab === "subscriptions" ? (
                <LazyPanel>
                  <SubscriptionsPanel api={session.api} merchant={merchant} assets={assets} />
                </LazyPanel>
              ) : null}
              {tab === "escrows" ? (
                <LazyPanel>
                  <EscrowsPanel
                    api={session.api}
                    merchant={merchant}
                    assets={assets}
                    session={session}
                  />
                </LazyPanel>
              ) : null}
              {tab === "settings" ? (
                <LazyPanel>
                  <SettingsPanel
                    api={session.api}
                    merchant={merchant}
                    session={session}
                    onMerchantChanged={loadMerchants}
                  />
                </LazyPanel>
              ) : null}
              {tab === "developers" ? (
                <LazyPanel>
                  <DevelopersPanel api={session.api} merchantId={merchant.id} />
                </LazyPanel>
              ) : null}
            </Tabs>
          </>
        ) : (
          <Onboarding session={session} onCreated={loadMerchants} />
        )}
      </main>
    </>
  );
}
