import { describe, expect, it, vi } from "vitest";
import {
  ConflictException,
  ForbiddenException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { PaymentsService } from "./payments";
import type { AuthUser } from "../common";
import type { PrismaService } from "../prisma.service";
import type { SorobanService } from "../soroban.service";
import type { AuditService } from "../audit.service";
import type { WebhooksService } from "../webhooks/webhooks.service";

const PAYER = `G${"A".repeat(55)}`;
const TOKEN = `C${"B".repeat(55)}`;
const USER: AuthUser = {
  id: "u_1",
  email: "owner@example.com",
  role: "MERCHANT",
  stellarAddress: null,
  scopedMerchantId: null,
  viaApiKey: false,
};

function build(options: {
  status?: string;
  merchantStatus?: string;
  registryId?: bigint | null;
  configured?: boolean;
} = {}) {
  const row = {
    id: "pay_1",
    merchantId: "m_1",
    payerAddress: PAYER,
    token: TOKEN,
    amount: 5000n,
    fee: 125n,
    net: 4875n,
    refunded: 0n,
    status: options.status ?? "PENDING",
    memo: "order-1",
    txHash: null,
    contractPaymentId: null,
    createdAt: new Date("2026-12-17T00:00:00.000Z"),
    settledAt: null,
    merchant: {
      id: "m_1",
      ownerUserId: "u_1",
      registryId: options.registryId === undefined ? 7n : options.registryId,
      name: "Acme",
      feeBps: 250,
      status: options.merchantStatus ?? "ACTIVE",
    },
  };
  const prisma = { payment: { findUnique: vi.fn(async () => row) } };
  const intent = {
    xdr: "AAAA",
    networkPassphrase: "Test SDF Network ; September 2015",
    contractId: TOKEN,
    method: "create_payment",
    description: "pay",
  };
  const soroban = {
    configured: options.configured ?? true,
    paymentIntent: vi.fn(async () => intent),
  };
  const service = new PaymentsService(
    prisma as unknown as PrismaService,
    soroban as unknown as SorobanService,
    { record: vi.fn() } as unknown as AuditService,
    { enqueueForMerchant: vi.fn() } as unknown as WebhooksService,
  );
  return { service, soroban, intent };
}

describe("PaymentsService.intent", () => {
  it("builds an intent for a pending payment on an active merchant", async () => {
    const { service, soroban, intent } = build();
    await expect(service.intent(USER, "pay_1")).resolves.toEqual(intent);
    expect(soroban.paymentIntent).toHaveBeenCalledWith({
      payer: PAYER,
      merchantId: 7n,
      token: TOKEN,
      amount: 5000n,
      memo: "order-1",
    });
  });

  it("allows repeated intent requests for the same pending payment", async () => {
    const { service, soroban } = build();
    await service.intent(USER, "pay_1");
    await service.intent(USER, "pay_1");
    expect(soroban.paymentIntent).toHaveBeenCalledTimes(2);
  });

  it.each(["SETTLED", "PARTIALLY_REFUNDED", "REFUNDED", "FAILED"])(
    "rejects a %s payment without building an intent",
    async (status) => {
      const { service, soroban } = build({ status });
      await expect(service.intent(USER, "pay_1")).rejects.toBeInstanceOf(ConflictException);
      expect(soroban.paymentIntent).not.toHaveBeenCalled();
    },
  );

  it("rejects a merchant without a registry id instead of using 0n", async () => {
    const { service, soroban } = build({ registryId: null });
    await expect(service.intent(USER, "pay_1")).rejects.toBeInstanceOf(ConflictException);
    expect(soroban.paymentIntent).not.toHaveBeenCalled();
  });

  it.each(["PENDING", "SUSPENDED", "CLOSED"])(
    "rejects an inactive %s merchant without building an intent",
    async (merchantStatus) => {
      const { service, soroban } = build({ merchantStatus });
      await expect(service.intent(USER, "pay_1")).rejects.toBeInstanceOf(ConflictException);
      expect(soroban.paymentIntent).not.toHaveBeenCalled();
    },
  );

  it("rejects unauthorized callers before checking state", async () => {
    const { service, soroban } = build();
    await expect(
      service.intent({ ...USER, id: "u_2" }, "pay_1"),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(soroban.paymentIntent).not.toHaveBeenCalled();
  });

  it("reports unconfigured Soroban after state preconditions pass", async () => {
    const { service, soroban } = build({ configured: false });
    await expect(service.intent(USER, "pay_1")).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(soroban.paymentIntent).not.toHaveBeenCalled();
  });
});
