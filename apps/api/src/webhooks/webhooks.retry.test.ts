import { describe, expect, it, vi } from "vitest";
import { ConflictException, ForbiddenException } from "@nestjs/common";
import type { AppConfig } from "../config";
import type { PrismaService } from "../prisma.service";
import type { AuditService } from "../audit.service";
import { WebhooksService } from "./webhooks.service";

const STRANGER = { id: "stranger", role: "USER", viaApiKey: false } as never;
const ADMIN = { id: "admin_1", role: "ADMIN", viaApiKey: false } as never;
const MERCHANT = { id: "m_1", ownerUserId: "owner_1" };

function delivery(overrides: Record<string, unknown> = {}) {
  return {
    id: "del_1",
    endpointId: "ep_1",
    event: "payment.settled",
    payload: { paymentId: "p_1" },
    status: "FAILED",
    attempts: 6,
    responseStatus: 500,
    lastError: "HTTP 500",
    nextAttemptAt: new Date("2026-12-01T00:00:00.000Z"),
    createdAt: new Date("2026-12-01T00:00:00.000Z"),
    deliveredAt: null,
    endpoint: { id: "ep_1", merchantId: MERCHANT.id, merchant: MERCHANT, active: true, deletedAt: null },
    ...overrides,
  };
}

function build(initial: ReturnType<typeof delivery>) {
  let row = { ...initial };
  const findUnique = vi.fn(async (args: { include?: unknown; select?: unknown }) => {
    if (args?.include) return { ...row, endpoint: initial.endpoint };
    if (args?.select) return { id: row.id, status: row.status };
    return { ...row };
  });
  const updateMany = vi.fn(
    async (args: { where: { id: string; status?: string }; data: Record<string, unknown> }) => {
      if (args.where.id !== row.id || (args.where.status && row.status !== args.where.status)) {
        return { count: 0 };
      }
      row = { ...row, ...args.data };
      return { count: 1 };
    },
  );
  const prisma = {
    webhookDelivery: { findUnique, updateMany },
  } as unknown as PrismaService;
  const audit = { record: vi.fn(async () => undefined) } as unknown as AuditService;
  const config = { env: { NODE_ENV: "test" } } as unknown as AppConfig;
  const service = new WebhooksService(prisma, config, audit);
  return { service, audit, findUnique, updateMany, getRow: () => row };
}

describe("WebhooksService.retry", () => {
  it("requeues FAILED deliveries while preserving attempts and diagnostic fields", async () => {
    const { service, audit, getRow } = build(delivery());
    const result = await service.retry(ADMIN, "del_1");

    expect(result.status).toBe("PENDING");
    expect(result.attempts).toBe(6);
    expect(result.lastError).toBe("HTTP 500");
    expect(result.responseStatus).toBe(500);
    expect(result.nextAttemptAt).not.toBe("2026-12-01T00:00:00.000Z");
    expect(getRow().attempts).toBe(6);
    expect(getRow().lastError).toBe("HTTP 500");
    expect(audit.record).toHaveBeenCalledWith(
      ADMIN,
      "webhook.delivery.retry",
      "WebhookDelivery",
      "del_1",
      expect.objectContaining({
        deliveryId: "del_1",
        endpointId: "ep_1",
        merchantId: "m_1",
        previous: expect.objectContaining({
          status: "FAILED",
          attempts: 6,
          lastError: "HTTP 500",
          responseStatus: 500,
        }),
        attempts: 6,
      }),
    );
  });

  it("rejects already DELIVERED deliveries with 409 and leaves the row unchanged", async () => {
    const { service, updateMany, getRow, audit } = build(
      delivery({ status: "DELIVERED", attempts: 1, deliveredAt: new Date("2026-12-01T00:01:00.000Z") }),
    );
    await expect(service.retry(ADMIN, "del_1")).rejects.toBeInstanceOf(ConflictException);
    await expect(service.retry(ADMIN, "del_1")).rejects.toThrow(/already been delivered/i);
    expect(getRow().status).toBe("DELIVERED");
    expect(getRow().attempts).toBe(1);
    expect(getRow().nextAttemptAt).toEqual(new Date("2026-12-01T00:00:00.000Z"));
    expect(updateMany.mock.calls[0]?.[0]?.data).not.toHaveProperty("attempts");
    expect(updateMany.mock.calls[0]?.[0]?.data).not.toHaveProperty("lastError");
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("rejects an in-flight PENDING delivery without clearing its claim timestamp", async () => {
    const claim = new Date(Date.now() + 45_000);
    const { service, getRow, updateMany, audit } = build(
      delivery({ status: "PENDING", attempts: 2, lastError: "HTTP 500", nextAttemptAt: claim }),
    );
    await expect(service.retry(ADMIN, "del_1")).rejects.toBeInstanceOf(ConflictException);
    await expect(service.retry(ADMIN, "del_1")).rejects.toThrow(/pending or in flight/i);
    expect(getRow().status).toBe("PENDING");
    expect(getRow().nextAttemptAt).toEqual(claim);
    expect(getRow().attempts).toBe(2);
    expect(updateMany.mock.calls[0]?.[0]?.where).toEqual({ id: "del_1", status: "FAILED" });
    expect(updateMany.mock.calls[0]?.[0]?.data?.status).toBe("PENDING");
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("allows only one of concurrent retries to requeue a FAILED delivery", async () => {
    const { service } = build(delivery());
    const results = await Promise.allSettled([
      service.retry(ADMIN, "del_1"),
      service.retry(ADMIN, "del_1"),
    ]);
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(ConflictException);
  });

  it("rejects callers without access to the delivery merchant", async () => {
    const { service, audit } = build(delivery());
    await expect(service.retry(STRANGER, "del_1")).rejects.toBeInstanceOf(ForbiddenException);
    expect(audit.record).not.toHaveBeenCalled();
  });
});
