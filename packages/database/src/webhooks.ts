import { Prisma } from "@prisma/client";

export interface WebhookDeliveryInput {
  merchantId: string;
  event: string;
  payload: Record<string, unknown>;
  dedupeKey: string;
}

type WebhookDeliveryWriter = Pick<
  Prisma.TransactionClient,
  "webhookEndpoint" | "webhookDelivery"
>;

/** Queues subscribed deliveries in the caller's transaction for durable projection. */
export async function createWebhookDeliveries(
  db: WebhookDeliveryWriter,
  input: WebhookDeliveryInput,
): Promise<number> {
  const endpoints = await db.webhookEndpoint.findMany({
    where: { merchantId: input.merchantId, active: true, events: { has: input.event } },
    select: { id: true },
  });
  if (endpoints.length === 0) return 0;

  const result = await db.webhookDelivery.createMany({
    data: endpoints.map((endpoint) => ({
      endpointId: endpoint.id,
      event: input.event,
      payload: input.payload as Prisma.InputJsonValue,
      dedupeKey: `${input.event}:${input.dedupeKey}:${endpoint.id}`,
      status: "PENDING",
      attempts: 0,
      nextAttemptAt: new Date(),
    })),
    skipDuplicates: true,
  });
  return result.count;
}
