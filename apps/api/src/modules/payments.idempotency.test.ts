import { describe, expect, it, vi } from "vitest";
import { PaymentsService } from "./payments";
import type { AuthUser } from "../common";
import type { PrismaService } from "../prisma.service";
import type { SorobanService } from "../soroban.service";
import type { AuditService } from "../audit.service";
import type { WebhooksService } from "../webhooks/webhooks.service";

const user: AuthUser = {
  id: "u_1",
  email: "merchant@example.test",
  role: "MERCHANT",
  stellarAddress: null,
  scopedMerchantId: null,
  viaApiKey: false,
};

const input = {
  merchantId: "m_1",
  token: "native",
  amount: "5000",
  payerAddress: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
};

function build() {
  const payment = {
    id: "pay_1",
    merchantId: "m_1",
    payerAddress: input.payerAddress,
    token: input.token,
    amount: 5000n,
    fee: 125n,
    net: 4875n,
    feeDrift: false,
    refunded: 0n,
    status: "PENDING",
    memo: null,
    txHash: null,
    contractPaymentId: null,
    createdAt: new Date("2026-12-20T00:00:00.000Z"),
    settledAt: null,
  };
  const prisma = {
    idempotencyKey: {
      findUnique: vi.fn(),
      deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      create: vi.fn().mockResolvedValue({ id: "idempotency_2" }),
      update: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
    },
    merchant: {
      findUnique: vi.fn().mockResolvedValue({
        id: "m_1",
        ownerUserId: "u_1",
        registryId: null,
        feeBps: 250,
        status: "ACTIVE",
      }),
    },
    payment: {
      create: vi.fn().mockResolvedValue(payment),
    },
  };
  const service = new PaymentsService(
    prisma as unknown as PrismaService,
    {
      has: () => false,
      effectiveFeeBps: async () => 250,
    } as unknown as SorobanService,
    { record: vi.fn().mockResolvedValue(undefined) } as unknown as AuditService,
    { enqueueForMerchant: vi.fn() } as unknown as WebhooksService,
  );
  return { prisma, service };
}

describe("payment idempotency key expiry", () => {
  it("releases an expired key before claiming it for a new request", async () => {
    const { prisma, service } = build();
    prisma.idempotencyKey.findUnique.mockResolvedValue({
      id: "idempotency_1",
      requestHash: "old-request",
      response: { payment: { id: "old-payment" }, transaction: null },
      expiresAt: new Date(Date.now() - 1),
    });

    const result = await service.create(user, input, "key-1");

    expect(result.payment.id).toBe("pay_1");
    expect(prisma.idempotencyKey.deleteMany).toHaveBeenCalledWith({
      where: { id: "idempotency_1", expiresAt: { lte: expect.any(Date) } },
    });
    expect(prisma.idempotencyKey.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        key: "key-1",
        scope: "payment.create:u_1",
      }),
    });
  });

  it("continues returning an active idempotent response", async () => {
    const { prisma, service } = build();
    const response = { payment: { id: "existing-payment" }, transaction: null };
    prisma.idempotencyKey.findUnique.mockResolvedValue({
      id: "idempotency_1",
      requestHash: JSON.stringify(input),
      response,
      expiresAt: new Date(Date.now() + 60_000),
    });

    await expect(service.create(user, input, "key-1")).resolves.toBe(response);
    expect(prisma.idempotencyKey.deleteMany).not.toHaveBeenCalled();
    expect(prisma.payment.create).not.toHaveBeenCalled();
  });
});
