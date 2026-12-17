import { describe, expect, it, vi } from "vitest";
import { createNotification } from "./notifications";

function store(result: { id: string } | Error) {
  const create = vi.fn(async () => {
    if (result instanceof Error) throw result;
    return result;
  });
  return { db: { notification: { create } }, create };
}

describe("createNotification", () => {
  it("persists lifecycle metadata and only sends populated optional fields", async () => {
    const { db, create } = store({ id: "notif_1" });
    const result = await createNotification(db, {
      type: "payment.settled",
      title: "Payment settled",
      body: "Payment p_1 settled.",
      merchantId: "m_1",
      entityType: "Payment",
      entityId: "p_1",
      metadata: { paymentId: "p_1", amount: "5000" },
      dedupeKey: "payment.settled:p_1:tx",
    });

    expect(result).toEqual({ created: true, id: "notif_1" });
    expect(create).toHaveBeenCalledWith({
      data: {
        type: "payment.settled",
        title: "Payment settled",
        body: "Payment p_1 settled.",
        channel: "in_app",
        merchantId: "m_1",
        entityType: "Payment",
        entityId: "p_1",
        metadata: { paymentId: "p_1", amount: "5000" },
        dedupeKey: "payment.settled:p_1:tx",
      },
    });
  });

  it("omits empty optional fields so general notifications stay sparse", async () => {
    const { db, create } = store({ id: "notif_2" });
    await createNotification(db, {
      type: "general",
      title: "Notice",
      body: "Hello",
      userId: null,
      merchantId: "",
      entityType: null,
      entityId: "",
      metadata: null,
      dedupeKey: "",
    });

    expect(create).toHaveBeenCalledWith({
      data: {
        type: "general",
        title: "Notice",
        body: "Hello",
        channel: "in_app",
      },
    });
  });

  it("treats a duplicate dedupe key as an idempotent no-op", async () => {
    const logger = vi.fn();
    const { db } = store(Object.assign(new Error("duplicate"), { code: "P2002" }));
    const result = await createNotification(
      db,
      {
        type: "invoice.paid",
        title: "Invoice paid",
        body: "Already processed",
        dedupeKey: "invoice.paid:inv_1:tx",
      },
      { logger },
    );

    expect(result).toEqual({ created: false, deduped: true });
    expect(logger).not.toHaveBeenCalled();
  });

  it("swallows storage failures and logs them instead of failing the caller", async () => {
    const logger = vi.fn();
    const { db } = store(new Error("database unavailable"));
    const result = await createNotification(
      db,
      { type: "refund.approved", title: "Refund approved", body: "Refund approved" },
      { logger },
    );

    expect(result).toEqual({ created: false, skipped: true });
    expect(logger).toHaveBeenCalledWith(
      "notification refund.approved was not recorded: database unavailable",
    );
  });

  it("skips cleanly when the persistence double has no notification writer", async () => {
    await expect(
      createNotification(undefined, { type: "general", title: "T", body: "B" }),
    ).resolves.toEqual({ created: false, skipped: true });
    await expect(
      createNotification({ payment: {} }, { type: "general", title: "T", body: "B" }),
    ).resolves.toEqual({ created: false, skipped: true });
  });
});
