import type { AssetRecord, PublicInvoiceRecord } from "@wpay/types";
import { Alert, Badge, Button, Card, statusTone } from "@wpay/ui";
import { formatAmount } from "@wpay/hooks";
import { safeWebsiteUrl } from "./invoice";

export function shortAddress(address: string): string {
  return `${address.slice(0, 8)}…${address.slice(-6)}`;
}

/**
 * Mirrors the checkout asset disclosure: the ticker is shown only when the
 * registry resolved the token. Unknown contracts are shown as addresses with an
 * explicit unverified warning.
 */
export function AssetDisclosure({ asset }: { asset: AssetRecord }): React.ReactElement {
  if (!asset.code) {
    return (
      <div className="wp-stack" style={{ gap: 8 }}>
        <Alert tone="error">
          Unverified asset: this token is not in the W-Pay asset registry. Do not assume it is a
          familiar ticker.
        </Alert>
        <span className="wp-mono">
          {shortAddress(asset.token)} · {asset.network} · not verified
        </span>
      </div>
    );
  }
  const flagged = !asset.verified || asset.riskLevel === "high";
  return (
    <div className="wp-stack" style={{ gap: 8 }}>
      <div className="wp-row" style={{ gap: 8, flexWrap: "wrap" }}>
        <strong>{asset.code}</strong>
        <Badge tone={asset.verified ? "success" : "danger"}>
          {asset.verified ? "Verified" : "Unverified"}
        </Badge>
      </div>
      <span className="wp-muted">
        {asset.issuer ? `Issuer ${shortAddress(asset.issuer)}` : "Native asset"} · {asset.network}
        {asset.riskLevel !== "low" ? ` · ${asset.riskLevel} risk` : ""}
      </span>
      {!asset.verified ? (
        <Alert tone="error">
          Warning: the registry does not verify this asset. Confirm the code, issuer and network
          before paying.
        </Alert>
      ) : null}
      {asset.verified && flagged ? (
        <Alert tone="error">Warning: this asset is flagged as high risk in the registry.</Alert>
      ) : null}
    </div>
  );
}

export function InvoiceCard(props: {
  invoice: PublicInvoiceRecord;
  copied: boolean;
  onCopyLink: () => void;
}): React.ReactElement {
  const { invoice } = props;
  const asset = invoice.asset;
  const decimals = Number.isInteger(asset.decimals) ? asset.decimals : 7;
  const website = safeWebsiteUrl(invoice.merchantWebsite);
  const feeProvided = invoice.fee !== null && invoice.fee !== undefined;
  const netProvided = invoice.net !== null && invoice.net !== undefined;

  return (
    <Card>
      <div className="wp-stack" style={{ gap: 10 }}>
        <div className="wp-row wp-between" style={{ gap: 12 }}>
          <div>
            <div className="wp-label">Paying</div>
            <strong>{invoice.merchantName || "W-Pay merchant"}</strong>
          </div>
          <Badge tone={statusTone(invoice.status)}>{invoice.status}</Badge>
        </div>
        {website ? (
          <a href={website} target="_blank" rel="noreferrer noopener">
            {website}
          </a>
        ) : null}
        {invoice.merchantDescription ? (
          <p className="wp-muted" style={{ margin: 0 }}>
            {invoice.merchantDescription}
          </p>
        ) : null}

        <div>
          <div className="wp-label">Amount due</div>
          <div className="mobile-amount">{formatAmount(invoice.amount, decimals)}</div>
          <div className="wp-mono">{invoice.number}</div>
        </div>

        <AssetDisclosure asset={asset} />

        <p className="wp-muted" style={{ margin: 0 }}>
          Due {new Date(invoice.dueAt).toLocaleString()}
          {invoice.memo ? ` · Memo ${invoice.memo}` : ""}
          {invoice.reference && invoice.reference !== invoice.memo
            ? ` · Ref ${invoice.reference}`
            : ""}
        </p>

        {feeProvided && netProvided ? (
          <dl className="wp-stack" style={{ gap: 6, margin: 0 }}>
            <div className="wp-row wp-between">
              <dt>Invoice amount</dt>
              <dd style={{ margin: 0 }}>{formatAmount(invoice.amount, decimals)}</dd>
            </div>
            <div className="wp-row wp-between">
              <dt>
                Platform fee ({(invoice.feeBps / 100).toFixed(2)}%)
                <span className="wp-muted"> included, deducted from merchant proceeds</span>
              </dt>
              <dd style={{ margin: 0 }}>{formatAmount(invoice.fee, decimals)}</dd>
            </div>
            <div className="wp-row wp-between">
              <dt>Merchant receives</dt>
              <dd style={{ margin: 0 }}>{formatAmount(invoice.net, decimals)}</dd>
            </div>
          </dl>
        ) : null}

        <Button variant="secondary" onClick={props.onCopyLink}>
          {props.copied ? "Link copied" : "Copy payment link"}
        </Button>
        {props.copied ? (
          <span className="wp-muted" role="status">
            Checkout link copied to the clipboard.
          </span>
        ) : null}

        <p className="wp-muted" style={{ margin: 0 }}>
          This mobile view is a read-only invoice lookup. Open the browser checkout to connect a
          wallet and pay; payments are only marked complete after network confirmation.
        </p>
      </div>
    </Card>
  );
}
