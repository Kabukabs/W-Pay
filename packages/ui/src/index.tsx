"use client";

import {
  cloneElement,
  isValidElement,
  useId,
  useRef,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";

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
}): ReactNode {
  return (
    <select
      id={props.id}
      className="wp-select"
      value={props.value}
      aria-label={props.ariaLabel}
      aria-describedby={props.describedBy}
      aria-invalid={props.invalid || undefined}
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

export interface TabOption<T extends string> {
  id: T;
  label: string;
}

/** WAI-ARIA tabs with roving tabindex and Arrow/Home/End keyboard support. */
export function Tabs<T extends string>(props: {
  label: string;
  tabs: Array<TabOption<T>>;
  value: T;
  onChange: (value: T) => void;
  idPrefix: string;
  className?: string;
  tabClassName?: string;
  children: ReactNode;
}): ReactNode {
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number): void {
    let nextIndex: number | null = null;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      nextIndex = (index + 1) % props.tabs.length;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      nextIndex = (index - 1 + props.tabs.length) % props.tabs.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = props.tabs.length - 1;
    }
    if (nextIndex === null) return;
    event.preventDefault();
    const next = props.tabs[nextIndex];
    if (!next) return;
    props.onChange(next.id);
    tabRefs.current[next.id]?.focus();
  }

  return (
    <>
      <div className={props.className ?? "wp-tabs"} role="tablist" aria-label={props.label}>
        {props.tabs.map((tab, index) => (
          <button
            key={tab.id}
            ref={(node) => {
              tabRefs.current[tab.id] = node;
            }}
            id={`${props.idPrefix}-tab-${tab.id}`}
            type="button"
            role="tab"
            aria-selected={props.value === tab.id}
            aria-controls={`${props.idPrefix}-panel-${tab.id}`}
            tabIndex={props.value === tab.id ? 0 : -1}
            className={props.tabClassName ?? "wp-tab"}
            data-active={props.value === tab.id}
            onClick={() => props.onChange(tab.id)}
            onKeyDown={(event) => handleKeyDown(event, index)}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        id={`${props.idPrefix}-panel-${props.value}`}
        aria-labelledby={`${props.idPrefix}-tab-${props.value}`}
        tabIndex={0}
      >
        {props.children}
      </div>
    </>
  );
}
