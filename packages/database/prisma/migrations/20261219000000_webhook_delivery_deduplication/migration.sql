ALTER TABLE "WebhookDelivery"
ADD COLUMN "dedupeKey" TEXT;

CREATE UNIQUE INDEX "WebhookDelivery_dedupeKey_key"
ON "WebhookDelivery"("dedupeKey");
