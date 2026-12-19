import { describe, expect, it, vi } from "vitest";
import { expireInvoiceAndQueueWebhook } from "./invoice-expiry";

const invoice = {
  id: "inv_1",
  merchantId: "m_1",
  number: "INV-1",
  amount: 5000n,
  dueAt: new Date("2026-12-17T00:00:00.000Z"),
};

describe("expireInvoiceAndQueueWebhook", () => {
  it("queues invoice.expired in the same transaction as the state transition", async () => {
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const findMany = vi.fn(async () => [{ id: "wh_1" }]);
    const createMany = vi.fn(async () => ({ count: 1 }));
    const tx = {
      invoice: { updateMany },
      webhookEndpoint: { findMany },
      webhookDelivery: { createMany },
    };
    const prisma = {
      $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<boolean>) =>
        callback(tx),
      ),
    };

    await expect(
      expireInvoiceAndQueueWebhook(prisma as never, invoice, { txHash: "a".repeat(64) }),
    ).resolves.toBe(true);
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: "inv_1", status: "OPEN" },
      data: { status: "EXPIRED" },
    });
    expect(createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        skipDuplicates: true,
        data: [
          expect.objectContaining({
            endpointId: "wh_1",
            event: "invoice.expired",
            dedupeKey: "invoice.expired:inv_1:wh_1",
            payload: expect.objectContaining({
              invoiceId: "inv_1",
              amount: "5000",
              dueAt: invoice.dueAt.toISOString(),
              txHash: "a".repeat(64),
            }),
          }),
        ],
      }),
    );
  });

  it("propagates delivery persistence errors so the transaction can roll back", async () => {
    const tx = {
      invoice: { updateMany: vi.fn(async () => ({ count: 1 })) },
      webhookEndpoint: { findMany: vi.fn(async () => [{ id: "wh_1" }]) },
      webhookDelivery: {
        createMany: vi.fn(async () => {
          throw new Error("delivery store down");
        }),
      },
    };
    const prisma = {
      $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<boolean>) =>
        callback(tx),
      ),
    };

    await expect(expireInvoiceAndQueueWebhook(prisma as never, invoice)).rejects.toThrow(
      "delivery store down",
    );
  });
});
