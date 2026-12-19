import { createWebhookDeliveries, type PrismaClient } from "@wpay/database";

interface InvoiceExpiryRecord {
  id: string;
  merchantId: string;
  number: string;
  amount: bigint | string;
  dueAt: Date;
}

interface ExpireInvoiceOptions {
  dueBefore?: Date;
  txHash?: string;
}

export async function expireInvoiceAndQueueWebhook(
  prisma: Pick<PrismaClient, "$transaction">,
  invoice: InvoiceExpiryRecord,
  options: ExpireInvoiceOptions = {},
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const updated = await tx.invoice.updateMany({
      where: {
        id: invoice.id,
        status: "OPEN",
        ...(options.dueBefore ? { dueAt: { lt: options.dueBefore } } : {}),
      },
      data: { status: "EXPIRED" },
    });
    if (updated.count === 0) return false;

    await createWebhookDeliveries(tx, {
      merchantId: invoice.merchantId,
      event: "invoice.expired",
      dedupeKey: invoice.id,
      payload: {
        invoiceId: invoice.id,
        number: invoice.number,
        merchantId: invoice.merchantId,
        amount: invoice.amount.toString(),
        dueAt: invoice.dueAt.toISOString(),
        status: "EXPIRED",
        ...(options.txHash ? { txHash: options.txHash } : {}),
      },
    });
    return true;
  });
}
