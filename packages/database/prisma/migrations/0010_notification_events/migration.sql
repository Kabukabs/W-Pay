-- In-app notification inbox metadata and event idempotency. Existing rows keep
-- the default "general" event type and have no related entity or dedupe key.
ALTER TABLE "Notification"
    ADD COLUMN "type" TEXT NOT NULL DEFAULT 'general',
    ADD COLUMN "entityType" TEXT,
    ADD COLUMN "entityId" TEXT,
    ADD COLUMN "metadata" JSONB,
    ADD COLUMN "dedupeKey" TEXT;

CREATE UNIQUE INDEX "Notification_dedupeKey_key" ON "Notification"("dedupeKey");
CREATE INDEX "Notification_userId_readAt_idx" ON "Notification"("userId", "readAt");
CREATE INDEX "Notification_entityType_entityId_idx" ON "Notification"("entityType", "entityId");
