"use client";

import {
  cloneElement,
  isValidElement,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { transactionExplorerUrl, type NetworkIdentity } from "@wpay/shared";

type Variant = "primary" | "secondary" | "danger";
type BadgeTone = "neutral" | "success" | "warning" | "danger";

export function Button(props: {
  children: ReactNode;
  onClick?: () => void;
  type?: "button" | "submit";
  variant?: Variant;
  disabled?: boolean;
  loading?: boolean;
  small?: boolean;
  style?: CSSProperties;
  title?: string;
  ariaDescribedBy?: string;
}): ReactNode {
  const classes = ["wp-btn"];
  if (props.variant === "secondary") classes.push("wp-btn-secondary");
  if (props.variant === "danger") classes.push("wp-btn-danger");
  if (props.small) classes.push("wp-btn-sm");
  return (
    <button
      type={props.type ?? "button"}
      className={classes.join(" ")}
      onClick={props.onClick}
      disabled={props.disabled || props.loading}
      aria-busy={props.loading || undefined}
      aria-describedby={props.ariaDescribedBy}
      title={props.title}
      style={props.style}
    >
      {props.loading ? <span className="wp-spinner" aria-hidden /> : null}
      {props.children}
    </button>
  );
}

export function Card(props: { children: ReactNode; title?: string; description?: string }): ReactNode {
  return (
    <section className="wp-card">
      {props.title ? <h2 className="wp-card-title">{props.title}</h2> : null}
      {props.description ? <p className="wp-muted">{props.description}</p> : null}
      {props.children}
    </section>
  );
}

export function Field(props: {
  label: string;
  children: ReactNode;
  error?: string;
  hint?: string;
}): ReactNode {
  const generatedId = useId();
  const hintId = props.hint ? `${generatedId}-hint` : undefined;
  const errorId = props.error ? `${generatedId}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;
  let controlId = generatedId;
  let control = props.children;
  if (isValidElement<{ id?: string; describedBy?: string; invalid?: boolean }>(control)) {
    controlId = control.props.id ?? generatedId;
    control = cloneElement(control, {
      id: controlId,
      describedBy: [control.props.describedBy, describedBy].filter(Boolean).join(" ") || undefined,
      invalid: Boolean(props.error) || control.props.invalid,
    });
  }
  return (
    <div className="wp-field">
      <label className="wp-label" htmlFor={controlId}>
        {props.label}
      </label>
      {control}
      {props.hint ? (
        <span id={hintId} className="wp-muted">
          {props.hint}
        </span>
      ) : null}
      {props.error ? (
        <span id={errorId} className="wp-error-text" role="alert">
          {props.error}
        </span>
      ) : null}
    </div>
  );
}

export function Input(props: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  type?: string;
  required?: boolean;
  min?: string;
  max?: string;
  minLength?: string;
  maxLength?: string;
  step?: string;
  disabled?: boolean;
  name?: string;
  id?: string;
  describedBy?: string;
  invalid?: boolean;
  ariaLabel?: string;
}): ReactNode {
  return (
    <input
      id={props.id}
      className="wp-input"
      value={props.value}
      onChange={(event) => props.onChange(event.target.value)}
      placeholder={props.placeholder}
      type={props.type ?? "text"}
      required={props.required}
      min={props.min}
      max={props.max}
      minLength={props.minLength ? Number(props.minLength) : undefined}
      maxLength={props.maxLength ? Number(props.maxLength) : undefined}
      step={props.step}
      disabled={props.disabled}
      name={props.name}
      aria-describedby={props.describedBy}
      aria-invalid={props.invalid || undefined}
      aria-label={props.ariaLabel}
    />
  );
}

export function Textarea(props: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  rows?: number;
  required?: boolean;
  id?: string;
  describedBy?: string;
  invalid?: boolean;
  ariaLabel?: string;
}): ReactNode {
  return (
    <textarea
      id={props.id}
      className="wp-textarea"
      value={props.value}
      onChange={(event) => props.onChange(event.target.value)}
      placeholder={props.placeholder}
      rows={props.rows ?? 3}
      required={props.required}
      aria-describedby={props.describedBy}
      aria-invalid={props.invalid || undefined}
      aria-label={props.ariaLabel}
    />
  );
}

export function Select(props: {
  value: string;
  onChange: (value: string) => void;
  options: Array<{ value: string; label: string }>;
  ariaLabel?: string;
  id?: string;
  describedBy?: string;
  invalid?: boolean;
  disabled?: boolean;
}): ReactNode {
  return (
    <select
      id={props.id}
      className="wp-select"
      value={props.value}
      aria-label={props.ariaLabel}
      aria-describedby={props.describedBy}
      aria-invalid={props.invalid || undefined}
      disabled={props.disabled}
      onChange={(event) => props.onChange(event.target.value)}
    >
      {props.options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

export function Badge(props: { children: ReactNode; tone?: BadgeTone }): ReactNode {
  const tone = props.tone ?? "neutral";
  const classes = ["wp-badge"];
  if (tone !== "neutral") classes.push(`wp-badge-${tone}`);
  return <span className={classes.join(" ")}>{props.children}</span>;
}

export function shortAddress(address: string): string {
  if (address.length <= 14) return address;
  return `${address.slice(0, 8)}…${address.slice(-6)}`;
}

/** Shortens a transaction hash for dense tables while keeping both ends. */
export function shortenTransactionHash(hash: string, head = 10, tail = 6): string {
  if (hash.length <= head + tail + 1) return hash;
  return `${hash.slice(0, head)}…${hash.slice(-tail)}`;
}

/** Copies text with the Clipboard API and reports failure instead of throwing. */
export async function copyTextToClipboard(
  text: string,
  clipboard: Pick<Clipboard, "writeText"> | null | undefined =
    typeof navigator !== "undefined" ? navigator.clipboard : undefined,
): Promise<boolean> {
  if (!clipboard || typeof clipboard.writeText !== "function") return false;
  try {
    await clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Full or truncated transaction hash with a copy action and a network-correct
 * explorer link. Copy failures expose a selectable read-only fallback.
 */
export function TransactionHash(props: {
  hash: string | null | undefined;
  network?: string | NetworkIdentity | null;
  truncate?: boolean;
  className?: string;
}): ReactNode {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const hash = typeof props.hash === "string" ? props.hash.trim() : "";
  if (!hash) return <span className="wp-muted">—</span>;
  const explorerUrl = transactionExplorerUrl(hash, props.network);
  const shown = props.truncate ? shortenTransactionHash(hash) : hash;
  const short = shortenTransactionHash(hash);

  async function copy(): Promise<void> {
    const copied = await copyTextToClipboard(hash);
    setCopyState(copied ? "copied" : "failed");
  }

  return (
    <span className={`wp-hash${props.className ? ` ${props.className}` : ""}`}>
      <span className="wp-mono wp-hash-value" title={hash} aria-label={`Transaction hash ${hash}`}>
        {shown}
      </span>
      <span className="wp-hash-actions">
        <button
          type="button"
          className="wp-btn wp-btn-secondary wp-btn-sm"
          onClick={() => void copy()}
          aria-label={`Copy transaction hash ${short}`}
        >
          Copy
        </button>
        {explorerUrl ? (
          <a
            className="wp-hash-link"
            href={explorerUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`View transaction ${short} on Stellar Expert (opens in a new tab)`}
          >
            Explorer ↗
          </a>
        ) : null}
      </span>
      {copyState === "copied" ? (
        <span className="wp-muted" role="status" aria-live="polite">
          Copied
        </span>
      ) : null}
      {copyState === "failed" ? (
        <span className="wp-hash-fallback" role="alert">
          Could not copy automatically. Select and copy the full hash:
          <input
            readOnly
            value={hash}
            aria-label="Full transaction hash"
            onFocus={(event) => event.currentTarget.select()}
          />
        </span>
      ) : null}
    </span>
  );
}

export interface AssetSummaryData {
  token: string;
  code: string | null;
  issuer: string | null;
  network: string;
  verified: boolean;
  known?: boolean;
  metadataAvailable?: boolean;
}

/**
 * Asset code, issuer, network and verification state. Unknown tokens are shown
 * by address only — a ticker is never inferred from a contract id.
 */
export function AssetSummary(props: { asset: AssetSummaryData }): ReactNode {
  const { asset } = props;
  if (!asset.code) {
    const warning =
      asset.metadataAvailable === false
        ? "Asset metadata is unavailable; this token has not been checked against the W-Pay asset registry."
        : "Unverified asset: this token is not in the W-Pay asset registry.";
    return (
      <span className="wp-asset-summary" title={warning}>
        <Badge tone="danger">Unverified asset</Badge>{" "}
        <span className="wp-mono" title={asset.token}>
          {shortAddress(asset.token || "unknown")}
        </span>{" "}
        <span className="wp-muted">
          · {asset.network}
          {asset.metadataAvailable === false ? " · registry unavailable" : ""}
        </span>
      </span>
    );
  }
  const warning = asset.verified
    ? null
    : "Unverified asset: the issuer is not verified in the W-Pay asset registry.";
  return (
    <span className="wp-asset-summary" title={warning ?? undefined}>
      <strong>{asset.code}</strong>{" "}
      <Badge tone={asset.verified ? "success" : "danger"}>
        {asset.verified ? "Verified" : "Unverified"}
      </Badge>{" "}
      <span className="wp-muted">
        {asset.issuer ? `issuer ${shortAddress(asset.issuer)}` : "native"} · {asset.network}
      </span>
    </span>
  );
}

/** Maps a domain status to a badge tone, so every app colours consistently. */
export function statusTone(status: string): BadgeTone {
  const normalized = status.toUpperCase();
  if (["ACTIVE", "SETTLED", "PAID", "RELEASED", "APPROVED", "SUCCESS", "OK", "DELIVERED"].includes(normalized)) {
    return "success";
  }
  if (["PENDING", "OPEN", "FUNDED", "CREATED", "DISPUTED", "SCHEDULED"].includes(normalized)) {
    return "warning";
  }
  if (["FAILED", "CANCELLED", "REJECTED", "SUSPENDED", "CLOSED", "EXPIRED", "LAPSED", "REFUNDED"].includes(normalized)) {
    return "danger";
  }
  return "neutral";
}

export function Alert(props: { children: ReactNode; tone?: "info" | "error" | "success" }): ReactNode {
  const classes = ["wp-alert"];
  if (props.tone === "error") classes.push("wp-alert-error");
  if (props.tone === "success") classes.push("wp-alert-success");
  return (
    <div
      className={classes.join(" ")}
      role={props.tone === "error" ? "alert" : "status"}
      aria-live={props.tone === "error" ? "assertive" : "polite"}
    >
      {props.children}
    </div>
  );
}

export interface AccountRecoveryProps {
  onRequestPasswordReset: (email: string) => Promise<unknown>;
  onRequestEmailVerification: (email: string) => Promise<unknown>;
  onResetPassword: (token: string, newPassword: string) => Promise<unknown>;
  onVerifyEmail: (token: string) => Promise<unknown>;
}

type AccountRecoveryMode = "closed" | "request-reset" | "request-verification" | "reset";

export function AccountRecovery(props: AccountRecoveryProps): ReactNode {
  const [mode, setMode] = useState<AccountRecoveryMode>("closed");
  const [email, setEmail] = useState("");
  const [token, setToken] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const handledInitialUrl = useRef(false);

  useEffect(() => {
    if (handledInitialUrl.current || typeof window === "undefined") return;
    handledInitialUrl.current = true;
    const url = new URL(window.location.href);
    const verifyToken = url.searchParams.get("verifyToken");
    const resetToken = url.searchParams.get("resetToken");
    if (!verifyToken && !resetToken) return;
    url.searchParams.delete("verifyToken");
    url.searchParams.delete("resetToken");
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);

    if (verifyToken) {
      setBusy(true);
      void props
        .onVerifyEmail(verifyToken)
        .then(() => setNotice("Email verified. You can now sign in."))
        .catch((cause: unknown) =>
          setError(cause instanceof Error ? cause.message : "email verification failed"),
        )
        .finally(() => setBusy(false));
    }
    if (resetToken) {
      setToken(resetToken);
      setMode("reset");
    }
  }, [props]);

  async function submitRequest(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (mode === "request-reset") {
        await props.onRequestPasswordReset(email);
        setNotice("If the account exists, an email with next steps will be sent.");
      } else {
        await props.onRequestEmailVerification(email);
        setNotice("If the account needs verification, an email with next steps will be sent.");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "request failed");
    } finally {
      setBusy(false);
    }
  }

  async function submitReset(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setError(null);
    setNotice(null);
    if (password !== confirmation) {
      setError("passwords do not match");
      return;
    }
    setBusy(true);
    try {
      await props.onResetPassword(token, password);
      setMode("closed");
      setPassword("");
      setConfirmation("");
      setNotice("Password updated. You can now sign in.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "password reset failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="wp-stack" style={{ marginTop: 16 }}>
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      {error ? <Alert tone="error">{error}</Alert> : null}
      {mode === "closed" ? (
        <div className="wp-row">
          <Button
            small
            variant="secondary"
            onClick={() => {
              setError(null);
              setNotice(null);
              setMode("request-reset");
            }}
          >
            Forgot password?
          </Button>
          <Button
            small
            variant="secondary"
            onClick={() => {
              setError(null);
              setNotice(null);
              setMode("request-verification");
            }}
          >
            Resend verification email
          </Button>
        </div>
      ) : null}
      {mode === "request-reset" || mode === "request-verification" ? (
        <form className="wp-stack" onSubmit={(event) => void submitRequest(event)}>
          <Field label="Account email">
            <Input value={email} onChange={setEmail} type="email" required />
          </Field>
          <div className="wp-row">
            <Button type="submit" loading={busy}>
              Send email
            </Button>
            <Button variant="secondary" onClick={() => setMode("closed")} disabled={busy}>
              Cancel
            </Button>
          </div>
        </form>
      ) : null}
      {mode === "reset" ? (
        <form className="wp-stack" onSubmit={(event) => void submitReset(event)}>
          <Field label="New password">
            <Input
              value={password}
              onChange={setPassword}
              type="password"
              minLength="10"
              maxLength="128"
              required
            />
          </Field>
          <Field label="Confirm new password">
            <Input
              value={confirmation}
              onChange={setConfirmation}
              type="password"
              minLength="10"
              maxLength="128"
              required
            />
          </Field>
          <Button type="submit" loading={busy}>
            Reset password
          </Button>
        </form>
      ) : null}
    </div>
  );
}

export function AccountPasswordChange(props: {
  onChangePassword: (currentPassword: string, newPassword: string) => Promise<unknown>;
  onCancel: () => void;
}): ReactNode {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setError(null);
    if (newPassword !== confirmation) {
      setError("passwords do not match");
      return;
    }
    setBusy(true);
    try {
      await props.onChangePassword(currentPassword, newPassword);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "password change failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Change password">
      <form className="wp-stack" onSubmit={(event) => void submit(event)}>
        <Field label="Current password">
          <Input value={currentPassword} onChange={setCurrentPassword} type="password" required />
        </Field>
        <Field label="New password">
          <Input
            value={newPassword}
            onChange={setNewPassword}
            type="password"
            minLength="10"
            maxLength="128"
            required
          />
        </Field>
        <Field label="Confirm new password">
          <Input
            value={confirmation}
            onChange={setConfirmation}
            type="password"
            minLength="10"
            maxLength="128"
            required
          />
        </Field>
        {error ? <Alert tone="error">{error}</Alert> : null}
        <div className="wp-row">
          <Button type="submit" loading={busy}>
            Update password
          </Button>
          <Button variant="secondary" onClick={props.onCancel} disabled={busy}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}

export function Stat(props: { label: string; value: ReactNode; hint?: string }): ReactNode {
  return (
    <div className="wp-card">
      <div className="wp-label">{props.label}</div>
      <div className="wp-amount">{props.value}</div>
      {props.hint ? <div className="wp-muted">{props.hint}</div> : null}
    </div>
  );
}

export function EmptyState(props: { title: string; description?: string }): ReactNode {
  return (
    <div className="wp-empty">
      <strong>{props.title}</strong>
      {props.description ? <p className="wp-muted">{props.description}</p> : null}
    </div>
  );
}

export function PaginationControls(props: {
  itemCount: number;
  hasMore: boolean;
  loading?: boolean;
  loadingMore?: boolean;
  error?: string | null;
  onLoadMore: () => void;
  onRetry?: () => void;
  onRefresh?: () => void;
  endLabel?: string;
}): ReactNode {
  const loading = props.loading ?? false;
  const loadingMore = props.loadingMore ?? false;
  const show = loading || loadingMore || Boolean(props.error) || props.itemCount > 0 || props.hasMore;
  if (!show) return null;
  return (
    <div className="wp-pagination" role="region" aria-label="List pagination">
      {props.error ? (
        <div className="wp-pagination-error" role="alert">
          <span>{props.error}</span>
          {props.onRetry ? (
            <Button small variant="secondary" onClick={props.onRetry}>
              Retry
            </Button>
          ) : null}
        </div>
      ) : null}
      <div className="wp-row wp-between">
        <span className="wp-muted" role="status" aria-live="polite">
          {loading
            ? "Loading…"
            : props.itemCount > 0
              ? `Showing ${props.itemCount} ${props.itemCount === 1 ? "item" : "items"}`
              : ""}
        </span>
        <div className="wp-row">
          {props.onRefresh ? (
            <Button
              small
              variant="secondary"
              onClick={props.onRefresh}
              disabled={loading || loadingMore}
            >
              Refresh
            </Button>
          ) : null}
          {props.hasMore ? (
            <Button
              small
              onClick={props.onLoadMore}
              loading={loadingMore}
              disabled={loading || loadingMore}
            >
              Load more
            </Button>
          ) : !loading && props.itemCount > 0 ? (
            <span className="wp-muted">{props.endLabel ?? "End of list"}</span>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function Spinner(): ReactNode {
  return (
    <span className="wp-spinner" role="status">
      <span className="wp-sr-only">Loading</span>
    </span>
  );
}

export function PageHeader(props: {
  title: string;
  description?: string;
  actions?: ReactNode;
}): ReactNode {
  return (
    <div className="wp-row wp-between" style={{ marginBottom: 20 }}>
      <div>
        <h1 style={{ margin: 0, fontSize: 26, letterSpacing: "-0.02em" }}>{props.title}</h1>
        {props.description ? <p className="wp-muted">{props.description}</p> : null}
      </div>
      {props.actions}
    </div>
  );
}

export function Brand(): ReactNode {
  return (
    <span className="wp-brand">
      <svg
        className="wp-brand-mark"
        viewBox="0 0 64 64"
        aria-hidden="true"
        focusable="false"
      >
        <defs>
          <linearGradient
            id="wpay-brand-gradient"
            x1="8"
            y1="4"
            x2="56"
            y2="62"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0" stopColor="#5B8CFF" />
            <stop offset="0.55" stopColor="#6E7BFF" />
            <stop offset="1" stopColor="#8B5CF6" />
          </linearGradient>
        </defs>
        <rect x="2" y="2" width="60" height="60" rx="16" fill="url(#wpay-brand-gradient)" />
        <rect
          x="2.75"
          y="2.75"
          width="58.5"
          height="58.5"
          rx="15.25"
          fill="none"
          stroke="#ffffff"
          strokeOpacity="0.22"
          strokeWidth="1.5"
        />
        <path
          d="M15 21 24.5 45 32 30.5 39.5 45 49 21"
          fill="none"
          stroke="#ffffff"
          strokeWidth="5.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M49 8.5 50.5 11.7 53.7 13.2 50.5 14.7 49 17.9 47.5 14.7 44.3 13.2 47.5 11.7Z"
          fill="#3EE8C0"
        />
      </svg>
      <span className="wp-brand-word">
        W<span className="wp-brand-accent">Pay</span>
      </span>
    </span>
  );
}

export interface NotificationInboxItem {
  id: string;
  type: string;
  title: string;
  body: string;
  readAt: string | null;
  entityType?: string | null;
  entityId?: string | null;
  metadata?: unknown;
  createdAt: string;
}

/**
 * Accessible in-app inbox presentation shared by merchant and admin dashboards.
 * Fetching, pagination and mutation state stay with each dashboard feature.
 */
export function NotificationInbox(props: {
  items: NotificationInboxItem[];
  loading?: boolean;
  error?: string | null;
  hasMore: boolean;
  loadingMore?: boolean;
  onLoadMore: () => void;
  onRetry: () => void;
  onRefresh: () => void;
  onMarkRead: (id: string) => void;
  onMarkAllRead: () => void;
  markingId?: string | null;
  markingAll?: boolean;
  actionError?: string | null;
  notice?: string | null;
  title?: string;
  description?: string;
  emptyTitle?: string;
  emptyDescription?: string;
}): ReactNode {
  const loading = props.loading ?? false;
  const loadingMore = props.loadingMore ?? false;
  const markingId = props.markingId ?? null;
  const markingAll = props.markingAll ?? false;
  const unreadCount = props.items.filter((item) => !item.readAt).length;
  const initialError = Boolean(props.error) && props.items.length === 0 && !loading;
  const busy = loading || loadingMore;

  return (
    <Card
      title={props.title ?? "Notifications"}
      description={
        props.description ??
        "In-app lifecycle events for payments, refunds, invoices, escrows, payment links and merchants. Email and push delivery are not configured."
      }
    >
      <div className="wp-row wp-between" style={{ marginBottom: 12 }}>
        <div className="wp-row">
          <span role="status" aria-live="polite">
            <Badge tone={unreadCount > 0 ? "warning" : "neutral"}>{unreadCount} unread</Badge>
          </span>
          {props.items.length > 0 ? (
            <span className="wp-muted">
              Showing {props.items.length} {props.items.length === 1 ? "notification" : "notifications"}
            </span>
          ) : null}
        </div>
        <div className="wp-row">
          <Button
            small
            variant="secondary"
            onClick={props.onRefresh}
            loading={loading}
            disabled={busy}
          >
            Refresh
          </Button>
          <Button
            small
            onClick={props.onMarkAllRead}
            loading={markingAll}
            disabled={busy || markingAll || unreadCount === 0}
            title={unreadCount === 0 ? "No unread notifications" : "Mark every visible notification as read"}
          >
            Mark all read
          </Button>
        </div>
      </div>

      {props.actionError ? <Alert tone="error">{props.actionError}</Alert> : null}
      {props.notice ? <Alert tone="success">{props.notice}</Alert> : null}

      {loading && props.items.length === 0 ? (
        <p className="wp-muted" role="status">
          Loading notifications…
        </p>
      ) : initialError ? (
        <div className="wp-row" style={{ marginBottom: 12 }}>
          <Alert tone="error">{props.error}</Alert>
          <Button small variant="secondary" onClick={props.onRetry}>
            Retry
          </Button>
        </div>
      ) : props.items.length === 0 ? (
        <EmptyState
          title={props.emptyTitle ?? "No notifications yet"}
          description={
            props.emptyDescription ??
            "Payment, refund, invoice, escrow, payment link and merchant events will appear here."
          }
        />
      ) : (
        <ul
          aria-label="Notification inbox"
          style={{ listStyle: "none", padding: 0, margin: 0, display: "grid", gap: 10 }}
        >
          {props.items.map((item) => {
            const unread = !item.readAt;
            const metadata =
              item.metadata !== null && item.metadata !== undefined
                ? typeof item.metadata === "string"
                  ? item.metadata
                  : JSON.stringify(item.metadata)
                : null;
            return (
              <li
                key={item.id}
                data-notification-id={item.id}
                data-read={unread ? "false" : "true"}
                aria-label={`${item.title}${unread ? ", unread" : ", read"}`}
                style={{
                  border: "1px solid var(--wp-border, #e2e8f0)",
                  borderRadius: 10,
                  padding: 12,
                  display: "grid",
                  gap: 6,
                }}
              >
                <div className="wp-row wp-between">
                  <div className="wp-row" style={{ flexWrap: "wrap" }}>
                    <Badge tone={unread ? "warning" : "neutral"}>
                      {unread ? "Unread" : "Read"}
                    </Badge>
                    <Badge tone="neutral">{item.type}</Badge>
                    <strong>{item.title}</strong>
                  </div>
                  <time dateTime={item.createdAt} className="wp-muted">
                    {new Date(item.createdAt).toLocaleString()}
                  </time>
                </div>
                <p style={{ margin: 0 }}>{item.body}</p>
                <div className="wp-row" style={{ flexWrap: "wrap" }}>
                  {item.entityType || item.entityId ? (
                    <span className="wp-muted">
                      Related:{" "}
                      <span className="wp-mono">
                        {item.entityType ?? "Entity"}
                        {item.entityId ? ` ${item.entityId}` : ""}
                      </span>
                    </span>
                  ) : null}
                  {metadata ? (
                    <span className="wp-muted">
                      Metadata:{" "}
                      <code className="wp-mono" style={{ overflowWrap: "anywhere" }}>
                        {metadata}
                      </code>
                    </span>
                  ) : null}
                  {unread ? (
                    <Button
                      small
                      variant="secondary"
                      loading={markingId === item.id}
                      disabled={markingId !== null || markingAll || busy}
                      title={`Mark "${item.title}" as read`}
                      onClick={() => props.onMarkRead(item.id)}
                    >
                      Mark read
                    </Button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <PaginationControls
        itemCount={props.items.length}
        hasMore={props.hasMore}
        loading={loading}
        loadingMore={loadingMore}
        error={props.items.length > 0 ? props.error : null}
        onLoadMore={props.onLoadMore}
        onRetry={props.onRetry}
        endLabel="All notifications loaded"
      />
    </Card>
  );
}

export { Tabs, type TabOption } from "./Tabs";
