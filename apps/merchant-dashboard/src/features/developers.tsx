"use client";

import { useCallback, useEffect, useState } from "react";
import type {
  ApiKeyRecord,
  WPayApi,
  WebhookDeliveryRecord,
  WebhookRecord,
} from "@wpay/sdk/api";
import type { WebhookEvent } from "@wpay/types";
import { Alert, Badge, Button, Card, EmptyState, Field, Input } from "@wpay/ui";
import { usePanelState } from "@wpay/hooks/tabs";
import { TableRegion } from "../components/TableRegion";

export default function Developers({
  api,
  merchantId,
}: {
  api: WPayApi;
  merchantId: string;
}): React.ReactElement {
  const [endpoints, setEndpoints] = usePanelState<WebhookRecord[]>(`m:${merchantId}:developers:endpoints`, []);
  const [keys, setKeys] = usePanelState<ApiKeyRecord[]>(`m:${merchantId}:developers:keys`, []);
  const [url, setUrl] = usePanelState(`m:${merchantId}:developers:url`, "");
  const [events, setEvents] = usePanelState(
    `m:${merchantId}:developers:events`,
    "payment.settled,invoice.paid,refund.requested,refund.approved",
  );
  const [keyName, setKeyName] = usePanelState(`m:${merchantId}:developers:keyName`, "server key");
  const [secret, setSecret] = useState<string | null>(null);
  const [createdKey, setCreatedKey] = usePanelState<string | null>(`m:${merchantId}:developers:createdKey`, null);
  const [error, setError] = usePanelState<string | null>(`m:${merchantId}:developers:error`, null);
  const [notice, setNotice] = usePanelState<string | null>(`m:${merchantId}:developers:notice`, null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editUrl, setEditUrl] = useState("");
  const [editEvents, setEditEvents] = useState("");
  const [deliveryEndpointId, setDeliveryEndpointId] = useState<string | null>(null);
  const [deliveries, setDeliveries] = useState<WebhookDeliveryRecord[]>([]);
  const [loadingDeliveries, setLoadingDeliveries] = useState(false);
  const [retryingDeliveryId, setRetryingDeliveryId] = useState<string | null>(null);
  const selectedDeliveryEndpoint = endpoints.find((entry) => entry.id === deliveryEndpointId);

  const reload = useCallback(async () => {
    try {
      const [endpointPage, keyPage] = await Promise.all([
        api.webhooks.list(merchantId),
        api.apiKeys.list(),
      ]);
      setEndpoints(endpointPage.items);
      setKeys(keyPage.items.filter((entry) => entry.merchantId === merchantId));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "failed to load developer settings");
    }
  }, [api, merchantId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  async function createEndpoint(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setError(null);
    setNotice(null);
    setSecret(null);
    try {
      const parsed = events
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean) as WebhookEvent[];
      const endpoint = await api.webhooks.create({ merchantId, url, events: parsed });
      setSecret(endpoint.secret ?? null);
      setUrl("");
      setNotice("Webhook registered. Copy the signing secret now; it is shown once.");
      await reload();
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
      if (deliveryEndpointId === id) {
        setDeliveryEndpointId(null);
        setDeliveries([]);
      }
      await reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not remove webhook");
    }
  }

  async function toggleDeliveries(id: string): Promise<void> {
    if (deliveryEndpointId === id) {
      setDeliveryEndpointId(null);
      setDeliveries([]);
      return;
    }
    setError(null);
    setDeliveryEndpointId(id);
    setDeliveries([]);
    setLoadingDeliveries(true);
    try {
      const page = await api.webhooks.deliveries(id);
      setDeliveries(page.items);
    } catch (cause) {
      setDeliveryEndpointId(null);
      setError(cause instanceof Error ? cause.message : "could not load webhook deliveries");
    } finally {
      setLoadingDeliveries(false);
    }
  }

  async function retryDelivery(deliveryId: string): Promise<void> {
    setError(null);
    setNotice(null);
    setRetryingDeliveryId(deliveryId);
    try {
      await api.webhooks.retry(deliveryId);
      setNotice("Webhook delivery queued for retry.");
      if (deliveryEndpointId) {
        const page = await api.webhooks.deliveries(deliveryEndpointId);
        setDeliveries(page.items);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not retry webhook delivery");
    } finally {
      setRetryingDeliveryId(null);
    }
  }

  function beginEdit(endpoint: WebhookRecord): void {
    setEditingId(endpoint.id);
    setEditUrl(endpoint.url);
    setEditEvents(endpoint.events.join(","));
  }

  async function saveEndpoint(): Promise<void> {
    if (!editingId) return;
    setError(null);
    setNotice(null);
    try {
      const parsed = editEvents
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean) as WebhookEvent[];
      await api.webhooks.update(editingId, { url: editUrl, events: parsed });
      setEditingId(null);
      setNotice("Webhook settings updated.");
      await reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not update webhook");
    }
  }

  async function setEndpointActive(endpoint: WebhookRecord): Promise<void> {
    setError(null);
    setNotice(null);
    try {
      await api.webhooks.update(endpoint.id, { active: !endpoint.active });
      setNotice(endpoint.active ? "Webhook disabled." : "Webhook enabled.");
      await reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not update webhook");
    }
  }

  async function rotateSecret(id: string): Promise<void> {
    if (
      !window.confirm(
        "Rotate this webhook secret? The previous secret remains valid during the configured grace period.",
      )
    ) {
      return;
    }
    setError(null);
    setNotice(null);
    setSecret(null);
    try {
      const rotation = await api.webhooks.rotateSecret(id);
      setSecret(rotation.secret);
      setNotice(
        `Secret rotated. The previous secret remains valid until ${new Date(rotation.previousSecretExpiresAt).toLocaleString()}.`,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not rotate webhook secret");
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
      await reload();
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
      await reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not revoke API key");
    }
  }

  return (
    <div className="wp-stack">
      <Card
        title="Webhooks"
        description="Signed with HMAC-SHA256 in the x-wpay-signature header. Failed deliveries retry with backoff and remain visible in recent delivery history."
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
              New signing secret (copy now; it is shown once):{" "}
              <span className="wp-mono">{secret}</span>
            </Alert>
          ) : null}
          <Button type="submit">Register webhook</Button>
        </form>
        <div style={{ marginTop: 20 }}>
          {endpoints.length === 0 ? (
            <EmptyState title="No webhook endpoints" />
          ) : (
            <TableRegion label="Webhook endpoints table" caption="Merchant webhook endpoints">
              <thead>
                <tr>
                  <th scope="col">URL</th>
                  <th scope="col">Events</th>
                  <th scope="col">Active</th>
                  <th scope="col" />
                </tr>
              </thead>
              <tbody>
                {endpoints.map((endpoint) => (
                  <tr key={endpoint.id}>
                    <td className="wp-mono">
                      {editingId === endpoint.id ? (
                        <Input
                          value={editUrl}
                          onChange={setEditUrl}
                          aria-label="Webhook endpoint URL"
                          required
                        />
                      ) : (
                        endpoint.url
                      )}
                    </td>
                    <td>
                      {editingId === endpoint.id ? (
                        <Input
                          value={editEvents}
                          onChange={setEditEvents}
                          aria-label="Webhook subscribed events"
                          required
                        />
                      ) : (
                        endpoint.events.join(", ")
                      )}
                    </td>
                    <td>
                      <Badge tone={endpoint.active ? "success" : "danger"}>
                        {endpoint.active ? "ACTIVE" : "DISABLED"}
                      </Badge>
                    </td>
                    <td>
                      {editingId === endpoint.id ? (
                        <div className="wp-row">
                          <Button small type="button" onClick={() => void saveEndpoint()}>
                            Save
                          </Button>
                          <Button
                            small
                            type="button"
                            variant="secondary"
                            onClick={() => setEditingId(null)}
                          >
                            Cancel
                          </Button>
                        </div>
                      ) : (
                        <div className="wp-row">
                          <Button
                            small
                            type="button"
                            variant="secondary"
                            onClick={() => beginEdit(endpoint)}
                          >
                            Edit
                          </Button>
                          <Button
                            small
                            type="button"
                            variant="secondary"
                            onClick={() => void setEndpointActive(endpoint)}
                          >
                            {endpoint.active ? "Disable" : "Enable"}
                          </Button>
                          <Button
                            small
                            type="button"
                            variant="secondary"
                            onClick={() => void toggleDeliveries(endpoint.id)}
                          >
                            {deliveryEndpointId === endpoint.id ? "Hide deliveries" : "Deliveries"}
                          </Button>
                          <Button
                            small
                            type="button"
                            variant="secondary"
                            onClick={() => void rotateSecret(endpoint.id)}
                          >
                            Rotate secret
                          </Button>
                          <Button
                            small
                            type="button"
                            variant="secondary"
                            onClick={() => void removeEndpoint(endpoint.id)}
                          >
                            Delete
                          </Button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </TableRegion>
          )}
          {deliveryEndpointId ? (
            <div style={{ marginTop: 20 }}>
              <h3>Recent webhook deliveries</h3>
              <p>Terminal failed deliveries can be retried while they remain within the configured retention window.</p>
              {loadingDeliveries ? (
                <p>Loading deliveries…</p>
              ) : deliveries.length === 0 ? (
                <EmptyState title="No recent deliveries" />
              ) : (
                <TableRegion label="Webhook deliveries table" caption="Recent webhook deliveries">
                  <thead>
                    <tr>
                      <th scope="col">Event</th>
                      <th scope="col">Status</th>
                      <th scope="col">Attempts</th>
                      <th scope="col">Response</th>
                      <th scope="col">Last error</th>
                      <th scope="col">Created</th>
                      <th scope="col" />
                    </tr>
                  </thead>
                  <tbody>
                    {deliveries.map((delivery) => (
                      <tr key={delivery.id}>
                        <td>{delivery.event}</td>
                        <td>
                          <Badge
                            tone={
                              delivery.status === "DELIVERED"
                                ? "success"
                                : delivery.status === "FAILED"
                                  ? "danger"
                                  : "warning"
                            }
                          >
                            {delivery.status}
                          </Badge>
                        </td>
                        <td>{delivery.attempts}</td>
                        <td>{delivery.responseStatus ?? "—"}</td>
                        <td>{delivery.lastError ?? "—"}</td>
                        <td>{new Date(delivery.createdAt).toLocaleString()}</td>
                        <td>
                          {delivery.status === "FAILED" ? (
                            <Button
                              small
                              variant="secondary"
                              loading={retryingDeliveryId === delivery.id}
                              disabled={!selectedDeliveryEndpoint?.active}
                              onClick={() => void retryDelivery(delivery.id)}
                            >
                              Retry
                            </Button>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </TableRegion>
              )}
            </div>
          ) : null}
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
          {keys.length === 0 ? (
            <EmptyState title="No active API keys" />
          ) : (
            <TableRegion label="API keys table" caption="Merchant API keys">
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Prefix</th>
                  <th scope="col">Last used</th>
                  <th scope="col" />
                </tr>
              </thead>
              <tbody>
                {keys.map((key) => (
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
        </div>
      </Card>
    </div>
  );
}

