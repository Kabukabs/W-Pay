"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { WPayApi } from "@wpay/sdk/api";
import type {
  PublicSubscriptionPlanRecord,
  SubscriptionRecord,
} from "@wpay/types";
import {
  Alert,
  AssetSummary,
  Badge,
  Button,
  Card,
  Field,
  Input,
  shortAddress,
} from "@wpay/ui";
import { formatAssetAmount } from "@wpay/hooks/assets";
import type { FreighterLike } from "@wpay/hooks/freighter";
import type { Session } from "@wpay/hooks/session";
import { safeHttpUrl } from "../lib/safe-url";

function formatInterval(seconds: number): string {
  if (seconds % 86_400 === 0) {
    const days = seconds / 86_400;
    return `${days} ${days === 1 ? "day" : "days"} (${seconds.toLocaleString()} seconds)`;
  }
  if (seconds % 3_600 === 0) {
    const hours = seconds / 3_600;
    return `${hours} ${hours === 1 ? "hour" : "hours"} (${seconds.toLocaleString()} seconds)`;
  }
  return `${seconds.toLocaleString()} seconds`;
}

type SubPhase = "idle" | "signing" | "submitting" | "confirmed";

function MerchantLink({ url }: { url: string }): React.ReactElement {
  const href = safeHttpUrl(url);
  if (!href) return <span className="wp-muted">{url}</span>;
  return (
    <a href={href} target="_blank" rel="noreferrer noopener">
      {url}
    </a>
  );
}

export function CheckoutAuth({ session }: { session: Session }): React.ReactElement {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function login(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const auth = await session.api.auth.login({ email, password });
      session.setSession(auth);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "sign-in failed");
    } finally {
      setBusy(false);
    }
  }

  async function walletLogin(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const { connectFreighter, signMessageWithFreighter } = await import("@wpay/hooks/freighter");
      const connected = await connectFreighter();
      const challenge = await session.api.auth.walletChallenge(connected.address);
      const signature = await signMessageWithFreighter(challenge.message, connected.address);
      const auth = await session.api.auth.walletVerify({
        address: connected.address,
        nonce: challenge.nonce,
        signature,
      });
      session.setSession(auth);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "wallet sign-in failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Sign in to subscribe" description="Subscriptions are tied to your W-Pay account.">
      <form onSubmit={login} className="wp-stack">
        <Field label="Email">
          <Input value={email} onChange={setEmail} type="email" required />
        </Field>
        <Field label="Password" error={error ?? undefined}>
          <Input value={password} onChange={setPassword} type="password" required />
        </Field>
        <div className="wp-row">
          <Button type="submit" loading={busy}>
            Sign in
          </Button>
          <Button variant="secondary" disabled={busy} onClick={() => void walletLogin()}>
            Sign in with wallet
          </Button>
        </div>
      </form>
    </Card>
  );
}

export default function SubscriberPlanCheckout({
  api,
  session,
  planId,
}: {
  api: WPayApi;
  session: Session;
  planId: string;
}): React.ReactElement {
  const [plan, setPlan] = useState<PublicSubscriptionPlanRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [cycles, setCycles] = useState("1");
  const [wallet, setWallet] = useState<string | null>(null);
  const walletProvider = useRef<FreighterLike | null>(null);
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState<SubPhase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<string | null>(null);
  const [subscription, setSubscription] = useState<SubscriptionRecord | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError(null);
    api.subscriptions
      .publicPlan(planId)
      .then((found) => {
        if (!active) return;
        setPlan(found);
        if (!found.redeemable) {
          setLoadError("This subscription plan is not accepting new subscribers.");
        }
      })
      .catch((cause: unknown) => {
        if (!active) return;
        setLoadError(cause instanceof Error ? cause.message : "subscription plan not found");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [api, planId]);

  const cycleCount = Number(cycles);
  const cyclesValid = Number.isInteger(cycleCount) && cycleCount >= 1 && cycleCount <= 120;
  const total = useMemo(() => {
    if (!plan || !cyclesValid) return null;
    try {
      return (BigInt(plan.amount) * BigInt(cycleCount)).toString();
    } catch {
      return null;
    }
  }, [plan, cyclesValid, cycleCount]);

  async function connect(): Promise<string | null> {
    setError(null);
    try {
      const { connectFreighter } = await import("@wpay/hooks/freighter");
      const connected = await connectFreighter();
      walletProvider.current = connected.wallet;
      setWallet(connected.address);
      return connected.address;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not connect wallet");
      return null;
    }
  }

  async function subscribe(): Promise<void> {
    if (!plan) return;
    setError(null);
    setNotice(null);
    setTxHash(null);
    if (!cyclesValid) {
      setError("Cycles must be a whole number between 1 and 120.");
      return;
    }
    if (!plan.redeemable) {
      setError("This subscription plan is not accepting new subscribers.");
      return;
    }
    if (!session.token || !session.user) {
      setError("Sign in to subscribe to this plan.");
      return;
    }
    setBusy(true);
    try {
      let walletApi = walletProvider.current;
      let subscriber = wallet;
      if (!walletApi || !subscriber) {
        const { connectFreighter } = await import("@wpay/hooks/freighter");
        const connected = await connectFreighter();
        walletProvider.current = connected.wallet;
        walletApi = connected.wallet;
        subscriber = connected.address;
        setWallet(subscriber);
      }
      const result = await api.subscriptions.subscribe({
        planId: plan.id,
        subscriber,
        cycles: cycleCount,
      });
      setSubscription(result.subscription);
      if (!result.transaction) {
        setNotice(
          "Subscription recorded. No on-chain transaction is configured for this plan; the merchant will confirm activation.",
        );
        return;
      }
      const { assertFreighterNetwork } = await import("@wpay/hooks/freighter");
      setPhase("signing");
      await assertFreighterNetwork(result.transaction.networkPassphrase, walletApi);
      const signed = await walletApi.signTransaction(result.transaction.xdr, {
        networkPassphrase: result.transaction.networkPassphrase,
        address: subscriber,
      });
      setPhase("submitting");
      const submitted = await api.raw<{ hash: string; status: string; ledger?: number }>(
        "POST",
        "/v1/transactions/submit",
        { xdr: signed.signedTxXdr },
      );
      if (submitted.status === "FAILED") {
        throw new Error(`transaction failed on chain (${submitted.hash})`);
      }
      if (submitted.status !== "SUCCESS") {
        throw new Error(
          `transaction is ${submitted.status.toLowerCase()} (${submitted.hash}); check your subscription status before retrying`,
        );
      }
      setTxHash(submitted.hash);
      setPhase("confirmed");
      setNotice(`Subscription confirmed on chain: ${submitted.hash}`);
    } catch (cause) {
      setPhase("idle");
      setError(cause instanceof Error ? cause.message : "subscription failed");
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return (
      <Card title="Subscription plan">
        <p className="wp-muted" role="status">
          Loading subscription plan…
        </p>
      </Card>
    );
  }

  if (!plan) {
    return (
      <Card title="Subscription plan">
        <Alert tone="error">{loadError ?? "Subscription plan not found."}</Alert>
      </Card>
    );
  }

  return (
    <div className="checkout-gap">
      <Card>
        <div className="checkout-merchant">
          <div className="checkout-avatar" aria-hidden>
            {(plan.merchantName ?? "W").slice(0, 1).toUpperCase()}
          </div>
          <div>
            <div className="wp-label">Subscribing to</div>
            <strong>{plan.merchantName ?? "W-Pay merchant"}</strong>
            {plan.merchantWebsite ? (
              <div>
                <MerchantLink url={plan.merchantWebsite} />
              </div>
            ) : null}
            {plan.merchantDescription ? (
              <p className="wp-muted">{plan.merchantDescription}</p>
            ) : null}
          </div>
          <Badge tone={plan.redeemable ? "neutral" : "danger"}>
            {plan.redeemable ? "Subscription plan" : "Unavailable"}
          </Badge>
        </div>

        <div className="checkout-amount-row">
          <div>
            <div className="wp-label">Amount per cycle</div>
            <div className="checkout-amount">{formatAssetAmount(plan.amount, plan.asset)}</div>
            <div className="wp-muted">
              <AssetSummary asset={plan.asset} />
            </div>
          </div>
          <div className="checkout-meta">
            <div>
              <span className="wp-label">Billing interval</span>
              <span>Every {formatInterval(plan.intervalSecs)}</span>
            </div>
          </div>
        </div>

        <div className="wp-stack" style={{ marginTop: 16 }}>
          <Field label="Cycles to prepay" hint="Prepay between 1 and 120 cycles.">
            <Input
              value={cycles}
              onChange={setCycles}
              type="number"
              min="1"
              max="120"
              step="1"
            />
          </Field>
          <dl className="checkout-breakdown">
            <div>
              <dt>Total prepaid</dt>
              <dd>
                {total && cyclesValid
                  ? formatAssetAmount(total, plan.asset)
                  : "Enter a valid number of cycles"}
              </dd>
            </div>
            <div>
              <dt>Terms</dt>
              <dd>
                You prepay {cyclesValid ? cycleCount : 0}{" "}
                {cycleCount === 1 ? "cycle" : "cycles"} for{" "}
                {total && cyclesValid ? formatAssetAmount(total, plan.asset) : "—"} now. The
                subscription renews every {formatInterval(plan.intervalSecs)} and can be cancelled
                from My subscriptions using the subscriber wallet.
              </dd>
            </div>
          </dl>
        </div>

        {loadError ? <Alert tone="error">{loadError}</Alert> : null}
        {error ? <Alert tone="error">{error}</Alert> : null}
        {notice ? <Alert tone="success">{notice}</Alert> : null}

        {!session.restoring && !session.token ? <CheckoutAuth session={session} /> : null}

        <div className="checkout-actions">
          {wallet ? (
            <div className="checkout-wallet">
              <span className="wp-mono" title={wallet}>
                Wallet {shortAddress(wallet)}
              </span>
              <Button
                variant="secondary"
                small
                onClick={() => {
                  walletProvider.current = null;
                  setWallet(null);
                }}
              >
                Disconnect
              </Button>
            </div>
          ) : (
            <Button variant="secondary" onClick={() => void connect()} disabled={busy}>
              Connect wallet
            </Button>
          )}
          <Button
            onClick={() => void subscribe()}
            loading={busy}
            disabled={busy || !plan.redeemable || !session.token || session.restoring}
          >
            Subscribe
          </Button>
        </div>

        {busy && phase !== "idle" ? (
          <p className="wp-muted" role="status">
            {phase === "signing"
              ? "Waiting for your wallet to sign the subscription transaction…"
              : phase === "submitting"
                ? "Submitting the signed subscription transaction to Stellar…"
                : "Confirming the subscription transaction on chain…"}
          </p>
        ) : null}

        {subscription && phase === "confirmed" ? (
          <Alert tone="success">
            Subscription active{txHash ? ` · transaction ${txHash}` : ""}.
          </Alert>
        ) : null}
      </Card>
    </div>
  );
}
