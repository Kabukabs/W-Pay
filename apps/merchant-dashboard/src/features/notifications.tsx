"use client";

import { useCallback, useState } from "react";
import type { WPayApi } from "@wpay/sdk/api";
import type { NotificationRecord } from "@wpay/types";
import { NotificationInbox } from "@wpay/ui";
import { usePagination } from "@wpay/hooks";

export default function Notifications({
  api,
  merchantId,
}: {
  api: WPayApi;
  merchantId: string;
}): React.ReactElement {
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [markingId, setMarkingId] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);

  const fetchPage = useCallback(
    (query: { cursor?: string; limit: number }) =>
      api.notifications.list({ merchantId, ...query }),
    [api, merchantId],
  );
  const page = usePagination<NotificationRecord>(fetchPage, [api, merchantId], { limit: 20 });

  async function markRead(id: string): Promise<void> {
    if (markingId || markingAll) return;
    setActionError(null);
    setNotice(null);
    setMarkingId(id);
    try {
      await api.notifications.markRead(id);
      page.refresh();
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "could not mark notification as read");
    } finally {
      setMarkingId(null);
    }
  }

  async function markAllRead(): Promise<void> {
    if (markingId || markingAll) return;
    setActionError(null);
    setNotice(null);
    setMarkingAll(true);
    try {
      const result = await api.notifications.markAllRead({ merchantId });
      setNotice(
        result.read > 0
          ? `Marked ${result.read} ${result.read === 1 ? "notification" : "notifications"} as read.`
          : "All notifications are already read.",
      );
      page.refresh();
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "could not mark all notifications read");
    } finally {
      setMarkingAll(false);
    }
  }

  return (
    <NotificationInbox
      items={page.items}
      loading={page.loading}
      error={page.error}
      hasMore={page.hasMore}
      loadingMore={page.loadingMore}
      onLoadMore={page.loadMore}
      onRetry={page.retry}
      onRefresh={() => {
        setActionError(null);
        setNotice(null);
        page.refresh();
      }}
      onMarkRead={(id) => void markRead(id)}
      onMarkAllRead={() => void markAllRead()}
      markingId={markingId}
      markingAll={markingAll}
      actionError={actionError}
      notice={notice}
      description="In-app lifecycle events for this merchant's payments, refunds, invoices, escrows, payment links and merchant account. Email, push and pager delivery are not configured."
    />
  );
}
