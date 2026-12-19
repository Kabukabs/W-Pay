"use client";

import { useState } from "react";
import type { UserRole } from "@wpay/types";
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
      if ((auth.user.role as UserRole) !== "ADMIN" && (auth.user.role as UserRole) !== "OPERATOR") {
        throw new Error("this account does not have operator access");
      }
      session.setSession(auth);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "login failed");
    } finally {
      setBusy(false);
    }
  }

  async function walletLogin(): Promise<void> {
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
      if ((auth.user.role as UserRole) !== "ADMIN" && (auth.user.role as UserRole) !== "OPERATOR") {
        throw new Error("this wallet does not have operator access");
      }
      session.setSession(auth);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "wallet sign-in failed");
    } finally {
      setBusy(false);
    }
  }

  const credentialError =
    error && /invalid (credentials|email or password)/i.test(error) ? error : null;

  return (
    <div className="admin-login">
      <div style={{ marginBottom: 20 }}>
        <Brand />
      </div>
      <Card title="Operator sign in">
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
          <Button variant="secondary" onClick={() => void walletLogin()} disabled={busy}>
            Sign in with admin wallet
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
      </Card>
    </div>
  );
}

