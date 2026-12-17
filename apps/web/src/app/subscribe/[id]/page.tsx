"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { Alert, Badge, Brand, Card } from "@wpay/ui";
import { useSession } from "@wpay/hooks/session";
import SubscriberPlanCheckout from "../../../components/SubscriberPlanCheckout";

export default function SubscribePage(): React.ReactElement {
  const params = useParams<{ id: string }>();
  const session = useSession();
  const planId = typeof params.id === "string" ? decodeURIComponent(params.id) : "";

  return (
    <main className="wp-container checkout-shell">
      <div className="checkout-brand">
        <Brand />
        <div className="wp-row">
          <Badge tone="neutral">Stellar · Soroban</Badge>
          <Link href="/landing" className="checkout-link">
            About W-Pay
          </Link>
        </div>
      </div>
      <h1 className="wp-sr-only">Subscription checkout</h1>
      {session.configError ? (
        <Card title="Checkout unavailable">
          <Alert tone="error">{session.configError}</Alert>
        </Card>
      ) : (
        <SubscriberPlanCheckout api={session.api} session={session} planId={planId} />
      )}
    </main>
  );
}
