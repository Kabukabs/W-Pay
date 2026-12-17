"use client";

import { useParams } from "next/navigation";
import { Alert, Card } from "@wpay/ui";
import { useSession } from "@wpay/hooks/session";
import EscrowPortal from "../../../components/EscrowPortal";

export default function EscrowPage(): React.ReactElement {
  const params = useParams<{ id: string }>();
  const session = useSession();
  const escrowId = typeof params.id === "string" ? decodeURIComponent(params.id) : "";

  if (session.configError) {
    return (
      <main className="wp-container checkout-shell">
        <Card title="Escrow unavailable">
          <Alert tone="error">{session.configError}</Alert>
        </Card>
      </main>
    );
  }

  return <EscrowPortal api={session.api} session={session} escrowId={escrowId} />;
}
