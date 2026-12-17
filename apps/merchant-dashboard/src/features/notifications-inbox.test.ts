import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { NotificationInbox, type NotificationInboxItem } from "@wpay/ui";

const NOW = "2026-12-17T00:00:00.000Z";

function item(overrides: Partial<NotificationInboxItem> = {}): NotificationInboxItem {
  return {
    id: "n_1",
    type: "payment.settled",
    title: "Payment settled",
    body: "Payment pay_1 settled for 5000 base units.",
    readAt: null,
    entityType: "Payment",
    entityId: "pay_1",
    metadata: { paymentId: "pay_1" },
    createdAt: NOW,
    ...overrides,
  };
}

function render(overrides: Partial<Parameters<typeof NotificationInbox>[0]> = {}): string {
  return renderToStaticMarkup(
    createElement(NotificationInbox, {
      items: [],
      hasMore: false,
      onLoadMore: vi.fn(),
      onRetry: vi.fn(),
      onRefresh: vi.fn(),
      onMarkRead: vi.fn(),
      onMarkAllRead: vi.fn(),
      ...overrides,
    }),
  );
}

function buttonMarkup(html: string, label: string): string {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(
    `<button[^>]*>(?:(?!</button>)[\\s\\S])*${escaped}</button>`,
  ).exec(html);
  return match?.[0] ?? "";
}

describe("NotificationInbox presentation", () => {
  it("shows a loading state and disables list controls", () => {
    const html = render({ loading: true });
    expect(html).toContain("Loading notifications…");
    expect(html).toContain("0 unread");
    expect(html).toContain("Loading…");
    expect(buttonMarkup(html, "Refresh")).toContain("disabled");
    expect(buttonMarkup(html, "Mark all read")).toContain("disabled");
    expect(html).toContain('title="No unread notifications"');
  });

  it("shows the initial error with retry recovery", () => {
    const html = render({ error: "could not load notifications" });
    expect(html).toContain('role="alert"');
    expect(html).toContain("could not load notifications");
    expect(buttonMarkup(html, "Retry")).toContain("Retry");
    expect(html).not.toContain("No notifications yet");
    expect(html).not.toContain('aria-label="Notification inbox"');
  });

  it("renders an accessible empty state", () => {
    const html = render();
    expect(html).toContain("No notifications yet");
    expect(html).toContain("Payment, refund, invoice, escrow, payment link and merchant events");
    expect(buttonMarkup(html, "Mark all read")).toContain("disabled");
    expect(html).not.toContain('aria-label="Notification inbox"');
  });

  it("renders unread/read rows with related entity, metadata and action feedback", () => {
    const html = render({
      items: [
        item(),
        item({
          id: "n_2",
          type: "invoice.paid",
          title: "Invoice paid",
          body: "Invoice INV-1 was paid in full.",
          readAt: "2026-12-17T01:00:00.000Z",
          entityType: "Invoice",
          entityId: "inv_1",
          metadata: { invoiceId: "inv_1" },
        }),
        item({
          id: "n_3",
          type: "general",
          title: "Notice",
          body: "Plain notice",
          entityType: null,
          entityId: null,
          metadata: null,
        }),
      ],
      actionError: "could not mark notification as read",
      notice: "Marked 1 notification as read.",
    });

    expect(html).toContain("2 unread");
    expect(html).toContain("Showing 3 notifications");
    expect(html).toContain('aria-label="Notification inbox"');
    expect(html).toContain('aria-label="Payment settled, unread"');
    expect(html).toContain('aria-label="Invoice paid, read"');
    expect(html).toContain('data-notification-id="n_1"');
    expect(html).toContain('data-read="false"');
    expect(html).toContain('data-read="true"');
    expect(html).toContain('dateTime="2026-12-17T00:00:00.000Z"');
    expect(html).toContain("Payment pay_1");
    expect(html).toContain("Invoice inv_1");
    expect(html).toContain("{&quot;paymentId&quot;:&quot;pay_1&quot;}");
    expect(html).toContain('title="Mark &quot;Payment settled&quot; as read"');
    expect(html).toContain("could not mark notification as read");
    expect(html).toContain("Marked 1 notification as read.");
    expect(html).toContain("All notifications loaded");
    expect(html).not.toContain("Load more");
  });

  it("only offers mark-read on unread rows and supports pagination", () => {
    const html = render({
      items: [
        item(),
        item({ id: "n_2", readAt: "2026-12-17T01:00:00.000Z" }),
      ],
      hasMore: true,
    });
    expect((html.match(/>Mark read</g) ?? []).length).toBe(1);
    expect(buttonMarkup(html, "Load more")).toContain("Load more");
    expect(buttonMarkup(html, "Mark all read")).not.toContain("disabled");
  });

  it("disables row and bulk actions while mutations are in flight", () => {
    const html = render({
      items: [item(), item({ id: "n_2", title: "Second" })],
      markingId: "n_1",
      markingAll: true,
    });
    const markButtons =
      html.match(/<button[^>]*>(?:(?!<\/button>)[\s\S])*Mark read<\/button>/g) ?? [];
    expect(markButtons).toHaveLength(2);
    expect(markButtons[0]).toContain('aria-busy="true"');
    expect(markButtons[0]).toContain("disabled");
    expect(markButtons[1]).toContain("disabled");
    expect(buttonMarkup(html, "Mark all read")).toContain("disabled");
    expect(buttonMarkup(html, "Mark all read")).toContain('aria-busy="true"');
  });

  it("shows a load-more error with retry alongside existing rows", () => {
    const html = render({
      items: [item({ readAt: "2026-12-17T01:00:00.000Z" })],
      hasMore: true,
      error: "page failed",
    });
    expect(html).toContain('aria-label="Notification inbox"');
    expect(html).toContain("page failed");
    expect(buttonMarkup(html, "Retry")).toContain("Retry");
    expect(html).not.toContain("Loading notifications…");
  });
});
