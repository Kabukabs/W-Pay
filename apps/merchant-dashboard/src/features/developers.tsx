"use client";

import { useCallback } from "react";
import type { ApiKeyRecord, WPayApi, WebhookRecord } from "@wpay/sdk/api";
import type { WebhookEvent } from "@wpay/types";
import { Alert, Badge, Button, Card, EmptyState, Field, Input, PaginationControls } from "@wpay/ui";
import { usePagination } from "@wpay/hooks";
import { usePanelState } from "@wpay/hooks/tabs";
import { TableRegion } from "../components/TableRegion";

export default function Developers({
  api,
  merchantId,
}: {
  api: WPayApi;
  merchantId: string;
}): React.ReactElement {
  const [url, setUrl] = usePanelState(`m:${merchantId}:developers:url`, "");
  const [events, setEvents] = usePanelState(
    `m:${merchantId}:developers:events`,
    "payment.settled,invoice.paid,refund.requested,refund.approved",
  );
  const [keyName, setKeyName] = usePanelState(`m:${merchantId}:developers:keyName`, "server key");
  const [secret, setSecret] = usePanelState<string | null>(`m:${merchantId}:developers:secret`, null);
  const [createdKey, setCreatedKey] = usePanelState<string | null>(
    `m:${merchantId}:developers:createdKey`,
    null,
  );
  const [error, setError] = usePanelState<string | null>(`m:${merchantId}:developers:error`, null);
  const [notice, setNotice] = usePanelState<string | null>(`m:${merchantId}:developers:notice`, null);

  const fetchEndpoints = useCallback(
    (query: { cursor?: string; limit: number }) => api.webhooks.list(merchantId, query),
    [api, merchantId],
  );
  const fetchKeys = useCallback(
    (query: { cursor?: string; limit: number }) => api.apiKeys.list(query),
    [api],
  );
  const endpoints = usePagination<WebhookRecord>(fetchEndpoints, [api, merchantId], { limit: 20 });
  const keys = usePagination<ApiKeyRecord>(fetchKeys, [api, merchantId], { limit: 20 });
  const visibleKeys = keys.items.filter((entry) => entry.merchantId === merchantId);

  async function createEndpoint(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const parsed = events
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean) as WebhookEvent[];
      const endpoint = await api.webhooks.create({ merchantId, url, events: parsed });
      setSecret(endpoint.secret ?? null);
      setUrl("");
      setNotice("Webhook registered. Copy the signing secret now; it is shown once.");
      endpoints.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not create webhook");
    }
  }

  async function removeEndpoint(id: string): Promise<void> {
    if (!window.confirm("Remove this webhook endpoint? Deliveries to it will stop.")) {
      return;
    }
    try {
      await api.webhooks.remove(id);
      endpoints.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not remove webhook");
    }
  }

  async function createKey(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const created = await api.apiKeys.create({ name: keyName, merchantId });
      setCreatedKey(created.key ?? null);
      setNotice("API key created. Copy it now; it is shown once.");
      keys.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not create API key");
    }
  }

  async function revokeKey(id: string): Promise<void> {
    if (!window.confirm("Revoke this API key? Integrations using it will fail immediately.")) {
      return;
    }
    try {
      await api.apiKeys.revoke(id);
      keys.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not revoke API key");
    }
  }

  return (
    <div className="wp-stack">
      <Card
        title="Webhooks"
        description="Signed with HMAC-SHA256 in the x-wpay-signature header. Failed deliveries retry with backoff."
      >
        <form onSubmit={createEndpoint} className="wp-stack">
          <Field label="Endpoint URL" hint="HTTPS is required in production.">
            <Input value={url} onChange={setUrl} placeholder="https://example.com/wpay" required />
          </Field>
          <Field label="Events" hint="Comma-separated event names.">
            <Input value={events} onChange={setEvents} required />
          </Field>
          {error ? <Alert tone="error">{error}</Alert> : null}
          {notice ? <Alert tone="success">{notice}</Alert> : null}
          {secret ? (
            <Alert tone="success">
              Signing secret: <span className="wp-mono">{secret}</span>
            </Alert>
          ) : null}
          <Button type="submit">Register webhook</Button>
        </form>
        <div style={{ marginTop: 20 }}>
          {endpoints.loading && endpoints.items.length === 0 ? (
            <p className="wp-muted" role="status">
              Loading webhook endpoints…
            </p>
          ) : endpoints.items.length === 0 ? (
            <EmptyState title="No webhook endpoints" />
          ) : (
            <TableRegion label="Webhook endpoints table" caption="Registered webhook endpoints">
              <thead>
                <tr>
                  <th scope="col">URL</th>
                  <th scope="col">Events</th>
                  <th scope="col">Active</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {endpoints.items.map((endpoint) => (
                  <tr key={endpoint.id}>
                    <td className="wp-mono">{endpoint.url}</td>
                    <td>{endpoint.events.join(", ")}</td>
                    <td>
                      <Badge tone={endpoint.active ? "success" : "danger"}>
                        {endpoint.active ? "ACTIVE" : "DISABLED"}
                      </Badge>
                    </td>
                    <td>
                      <Button
                        small
                        variant="secondary"
                        onClick={() => void removeEndpoint(endpoint.id)}
                      >
                        Delete
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </TableRegion>
          )}
          <PaginationControls
            itemCount={endpoints.items.length}
            hasMore={endpoints.hasMore}
            loading={endpoints.loading}
            loadingMore={endpoints.loadingMore}
            error={endpoints.items.length > 0 || endpoints.loaded ? endpoints.error : null}
            onLoadMore={endpoints.loadMore}
            onRetry={endpoints.retry}
            onRefresh={endpoints.refresh}
          />
        </div>
      </Card>

      <Card
        title="API keys"
        description="Use x-api-key for server-to-server calls. A merchant-scoped key cannot read other merchants."
      >
        <form onSubmit={createKey} className="wp-stack">
          <Field label="Key name">
            <Input value={keyName} onChange={setKeyName} required />
          </Field>
          {createdKey ? (
            <Alert tone="success">
              API key: <span className="wp-mono">{createdKey}</span>
            </Alert>
          ) : null}
          <Button type="submit">Create key</Button>
        </form>
        <div style={{ marginTop: 20 }}>
          {keys.loading && keys.items.length === 0 ? (
            <p className="wp-muted" role="status">
              Loading API keys…
            </p>
          ) : visibleKeys.length === 0 ? (
            <EmptyState title="No active API keys" />
          ) : (
            <TableRegion label="API keys table" caption="Active API keys for this merchant">
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Prefix</th>
                  <th scope="col">Last used</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {visibleKeys.map((key) => (
                  <tr key={key.id}>
                    <td>{key.name}</td>
                    <td className="wp-mono">{key.prefix}…</td>
                    <td>{key.lastUsedAt ? new Date(key.lastUsedAt).toLocaleString() : "never"}</td>
                    <td>
                      <Button small variant="secondary" onClick={() => void revokeKey(key.id)}>
                        Revoke
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </TableRegion>
          )}
          <PaginationControls
            itemCount={visibleKeys.length}
            hasMore={keys.hasMore}
            loading={keys.loading}
            loadingMore={keys.loadingMore}
            error={keys.items.length > 0 || keys.loaded ? keys.error : null}
            onLoadMore={keys.loadMore}
            onRetry={keys.retry}
            onRefresh={keys.refresh}
          />
        </div>
      </Card>
    </div>
  );
}
