import { describe, expect, it, vi } from "vitest";
import { createWebhookDeliveries } from "./webhooks";

describe("createWebhookDeliveries", () => {
  it("queues only active endpoints subscribed to the event with stable dedupe keys", async () => {
    const createMany = vi.fn(async () => ({ count: 2 }));
    const db = {
      webhookEndpoint: {
        findMany: vi.fn(async () => [{ id: "wh_1" }, { id: "wh_2" }]),
      },
      webhookDelivery: { createMany },
    };

    await expect(
      createWebhookDeliveries(db as never, {
        merchantId: "m_1",
        event: "payment.settled",
        payload: { paymentId: "p_1", txHash: "a".repeat(64) },
        dedupeKey: "p_1:tx_1",
      }),
    ).resolves.toBe(2);

    expect(db.webhookEndpoint.findMany).toHaveBeenCalledWith({
      where: {
        merchantId: "m_1",
        active: true,
        events: { has: "payment.settled" },
      },
      select: { id: true },
    });
    expect(createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        skipDuplicates: true,
        data: [
          expect.objectContaining({
            endpointId: "wh_1",
            event: "payment.settled",
            dedupeKey: "payment.settled:p_1:tx_1:wh_1",
          }),
          expect.objectContaining({
            endpointId: "wh_2",
            dedupeKey: "payment.settled:p_1:tx_1:wh_2",
          }),
        ],
      }),
    );
  });

  it("does not create deliveries when there are no active subscriptions", async () => {
    const createMany = vi.fn();
    const db = {
      webhookEndpoint: { findMany: vi.fn(async () => []) },
      webhookDelivery: { createMany },
    };

    await expect(
      createWebhookDeliveries(db as never, {
        merchantId: "m_1",
        event: "invoice.paid",
        payload: { invoiceId: "inv_1" },
        dedupeKey: "inv_1:tx_1",
      }),
    ).resolves.toBe(0);
    expect(createMany).not.toHaveBeenCalled();
  });
});
