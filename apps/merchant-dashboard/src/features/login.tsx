"use client";

import { useState } from "react";
import { AccountRecovery, Alert, Brand, Button, Card, Field, Input } from "@wpay/ui";
import type { Session } from "@wpay/hooks/session";

export default function Login({ session }: { session: Session }): React.ReactElement {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const auth = await session.api.auth.login({ email, password });
      session.setSession(auth);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "login failed");
    } finally {
      setBusy(false);
    }
  }

  const credentialError =
    error && /invalid (credentials|email or password)/i.test(error) ? error : null;

  return (
    <div className="dash-login">
      <div style={{ marginBottom: 20 }}>
        <Brand />
      </div>
      <Card title="Merchant sign in" description="Use your email account or onboard a wallet below.">
        <form onSubmit={submit} className="wp-stack">
          <Field label="Email">
            <Input value={email} onChange={setEmail} type="email" required />
          </Field>
          <Field label="Password" error={credentialError ?? undefined}>
            <Input value={password} onChange={setPassword} type="password" required />
          </Field>
          {error && !credentialError ? <Alert tone="error">{error}</Alert> : null}
          <Button type="submit" loading={busy}>
            Sign in
          </Button>
        </form>
        <AccountRecovery
          onRequestPasswordReset={(accountEmail) =>
            session.api.auth.requestPasswordReset({ email: accountEmail })
          }
          onRequestEmailVerification={(accountEmail) =>
            session.api.auth.requestEmailVerification({ email: accountEmail })
          }
          onResetPassword={(token, newPassword) =>
            session.api.auth.resetPassword({ token, newPassword })
          }
          onVerifyEmail={(token) => session.api.auth.verifyEmail({ token })}
        />
        <div style={{ marginTop: 20 }}>
          <WalletSignIn session={session} label="Sign in with a Stellar wallet instead" />
        </div>
      </Card>
    </div>
  );
}

export function WalletSignIn({
  session,
  label,
}: {
  session: Session;
  label: string;
}): React.ReactElement {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function signIn(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const { freighterAddress, signMessageWithFreighter } = await import("@wpay/hooks/freighter");
      const address = await freighterAddress();
      const challenge = await session.api.auth.walletChallenge(address);
      const signature = await signMessageWithFreighter(challenge.message, address);
      const auth = await session.api.auth.walletVerify({
        address,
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
    <div className="wp-stack">
      {error ? <Alert tone="error">{error}</Alert> : null}
      <Button variant="secondary" onClick={() => void signIn()} loading={busy}>
        {label}
      </Button>
    </div>
  );
}

