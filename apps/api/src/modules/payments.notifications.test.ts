import { describe, expect, it, vi } from "vitest";
import { BadRequestException } from "@nestjs/common";
import { PaymentsService } from "./payments";
import type { AuthUser } from "../common";
import type { PrismaService } from "../prisma.service";
import type { SorobanService } from "../soroban.service";
import type { AuditService } from "../audit.service";

const PAYER = `G${"A".repeat(55)}`;
const TOKEN = `C${"B".repeat(55)}`;
const TX_HASH = "c".repeat(64);

const USER: AuthUser = {
  id: "u_1",
  email: "owner@example.com",
  role: "MERCHANT",
  stellarAddress: null,
  scopedMerchantId: null,
  viaApiKey: false,
};

const MERCHANT = {
  id: "m_1",
  ownerUserId: "u_1",
  registryId: 7n,
  name: "Acme",
  feeBps: 250,
};

function paymentRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "pay_1",
    merchantId: "m_1",
    payerAddress: PAYER,
    token: TOKEN,
    amount: 5000n,
    fee: 125n,
    net: 4875n,
    refunded: 0n,
    status: "PENDING",
    memo: "INV-202612-ABC123",
    txHash: null,
    contractPaymentId: null,
    createdAt: new Date("2026-12-17T00:00:00.000Z"),
    settledAt: null,
    merchant: MERCHANT,
    ...overrides,
  };
}

function build(options: { outcome?: { status: string; ledger?: number }; linkedInvoices?: unknown[] } = {}) {
  const notification = {
    create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
      id: "n_1",
      ...data,
    })),
  };
  const row = paymentRow();
  const settled = {
    ...row,
    status: "SETTLED",
    txHash: TX_HASH,
    fee: 125n,
    net: 4875n,
    contractPaymentId: 99n,
    settledAt: new Date(),
  };
  const tx = {
    payment: {
      updateMany: vi.fn(async () => ({ count: 1 })),
      findUniqueOrThrow: vi.fn(async () => settled),
    },
    invoice: {
      updateMany: vi.fn(async () => ({ count: 1 })),
      findMany: vi.fn(async () => options.linkedInvoices ?? []),
    },
    webhookEndpoint: { findMany: vi.fn(async () => [{ id: "wh_1" }]) },
    webhookDelivery: { createMany: vi.fn(async () => ({ count: 1 })) },
  };
  const prisma = {
    payment: {
      findUnique: vi.fn(async () => row),
      updateMany: tx.payment.updateMany,
      findUniqueOrThrow: tx.payment.findUniqueOrThrow,
    },
    invoice: {
      updateMany: tx.invoice.updateMany,
      findMany: vi.fn(async () => options.linkedInvoices ?? []),
    },
    notification,
    $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
  };
  const soroban = {
    configured: true,
    gateway: {
      awaitTransaction: vi.fn(async () => ({
        status: options.outcome?.status ?? "SUCCESS",
        ledger: options.outcome?.ledger ?? 100,
      })),
    },
    verifyPaymentTransaction: vi.fn(async () => ({
      txHash: TX_HASH,
      ledger: 100,
      contractPaymentId: 99n,
      payer: PAYER,
      merchantId: 7n,
      token: TOKEN,
      amount: 5000n,
      fee: 125n,
      memo: "INV-202612-ABC123",
      createdAt: new Date("2026-12-17T00:00:00.000Z"),
    })),
  };
  const audit = { record: vi.fn(async () => undefined) };
  const service = new PaymentsService(
    prisma as unknown as PrismaService,
    soroban as unknown as SorobanService,
    audit as unknown as AuditService,
  );
  return { service, prisma, notification, audit, tx };
}

describe("PaymentsService lifecycle notifications", () => {
  it("emits payment.failed when the network reports a failed transaction", async () => {
    const { service, notification } = build({ outcome: { status: "FAILED" } });
    await expect(service.confirm(USER, "pay_1", TX_HASH)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: "payment.failed",
        title: "Payment failed",
        merchantId: "m_1",
        entityType: "Payment",
        entityId: "pay_1",
        dedupeKey: `payment.failed:pay_1:${TX_HASH}`,
        metadata: {
          paymentId: "pay_1",
          merchantId: "m_1",
          txHash: TX_HASH,
          status: "FAILED",
          amount: "5000",
        },
      }),
    });
  });

  it("emits payment.settled and linked invoice.paid notifications after confirmation", async () => {
    const linkedInvoice = {
      id: "inv_1",
      number: "INV-202612-ABC123",
      merchantId: "m_1",
      amount: 5000n,
      contractInvoiceId: 55n,
    };
    const { service, notification, audit, prisma, tx } = build({
      linkedInvoices: [linkedInvoice],
    });
    const result = await service.confirm(USER, "pay_1", TX_HASH);
    expect(result.status).toBe("SETTLED");
    expect(audit.record).toHaveBeenCalledWith(
      USER,
      "payment.confirmed",
      "Payment",
      "pay_1",
      expect.objectContaining({ txHash: TX_HASH, contractPaymentId: "99" }),
    );
    expect(prisma.invoice.findMany).toHaveBeenCalledOnce();
    expect(notification.create).toHaveBeenCalledTimes(2);
    expect(notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: "payment.settled",
        merchantId: "m_1",
        entityType: "Payment",
        entityId: "pay_1",
        dedupeKey: `payment.settled:pay_1:${TX_HASH}`,
        metadata: expect.objectContaining({
          paymentId: "pay_1",
          merchantId: "m_1",
          amount: "5000",
          fee: "125",
          net: "4875",
          txHash: TX_HASH,
          contractPaymentId: "99",
          ledger: 100,
          invoiceIds: ["inv_1"],
        }),
      }),
    });
    expect(notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: "invoice.paid",
        merchantId: "m_1",
        entityType: "Invoice",
        entityId: "inv_1",
        dedupeKey: `invoice.paid:inv_1:${TX_HASH}`,
        metadata: expect.objectContaining({
          invoiceId: "inv_1",
          number: "INV-202612-ABC123",
          merchantId: "m_1",
          paymentId: "pay_1",
          amount: "5000",
          txHash: TX_HASH,
        }),
      }),
    });
    expect(tx.webhookDelivery.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        skipDuplicates: true,
        data: [
          expect.objectContaining({
            endpointId: "wh_1",
            event: "payment.settled",
            dedupeKey: `payment.settled:pay_1:${TX_HASH}:wh_1`,
            payload: {
              paymentId: "pay_1",
              merchantId: "m_1",
              txHash: TX_HASH,
              contractPaymentId: "99",
              ledger: 100,
              amount: "5000",
              fee: "125",
              net: "4875",
            },
          }),
        ],
      }),
    );
    expect(tx.webhookDelivery.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        skipDuplicates: true,
        data: [
          expect.objectContaining({
            endpointId: "wh_1",
            event: "invoice.paid",
            dedupeKey: `invoice.paid:inv_1:${TX_HASH}:wh_1`,
            payload: {
              invoiceId: "inv_1",
              number: "INV-202612-ABC123",
              merchantId: "m_1",
              amount: "5000",
              paymentId: "pay_1",
              txHash: TX_HASH,
              contractInvoiceId: "55",
              contractPaymentId: "99",
            },
          }),
        ],
      }),
    );
  });

  it("does not fail payment confirmation when notification storage is down", async () => {
    const { service, notification, audit } = build();
    notification.create.mockRejectedValue(new Error("notification store down"));
    const result = await service.confirm(USER, "pay_1", TX_HASH);
    expect(result.status).toBe("SETTLED");
    expect(audit.record).toHaveBeenCalledOnce();
  });
});
