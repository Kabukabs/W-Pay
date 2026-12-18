"use client";

import { useState } from "react";
import type { WPayApi } from "@wpay/sdk/api";
import type { TransactionIntent } from "@wpay/types";
import { Alert, Button, Card } from "@wpay/ui";
import { freighterAddress, signWithFreighter } from "@wpay/hooks/freighter";

export default function IntentSigner({
  api,
  intent,
  description,
  onSigned,
  onDismiss,
}: {
  api: WPayApi;
  intent: TransactionIntent;
  description: string;
  onSigned: (hash: string) => void;
  onDismiss: () => void;
}): React.ReactElement {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function sign(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const address = await freighterAddress();
      const signedXdr = await signWithFreighter(intent.xdr, intent.networkPassphrase, address);
      const submitted = await api.transactions.submit(signedXdr);
      if (submitted.status !== "SUCCESS") {
        throw new Error(`transaction ${submitted.status.toLowerCase()} (${submitted.hash})`);
      }
      onSigned(submitted.hash);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "signing failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title={description} description={`${intent.method} on ${intent.contractId}`}>
      <pre className="admin-xdr">{intent.xdr}</pre>
      <p className="wp-muted">
        The API never signs or submits admin actions on its own. Sign with the required
        admin/operator key; the result below reflects the final ledger status.
      </p>
      {error ? <Alert tone="error">{error}</Alert> : null}
      <div className="wp-row" style={{ marginTop: 12 }}>
        <Button onClick={() => void sign()} loading={busy}>
          Sign &amp; submit
        </Button>
        <Button variant="secondary" onClick={onDismiss} disabled={busy}>
          Dismiss
        </Button>
      </div>
    </Card>
  );
}

