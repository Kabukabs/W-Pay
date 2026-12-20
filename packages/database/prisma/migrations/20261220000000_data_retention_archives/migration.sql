CREATE INDEX "RefreshToken_familyId_expiresAt_idx"
  ON "RefreshToken"("familyId", "expiresAt");

CREATE INDEX "WebhookDelivery_status_deliveredAt_idx"
  ON "WebhookDelivery"("status", "deliveredAt");

CREATE INDEX "IndexedEvent_processedAt_idx"
  ON "IndexedEvent"("processedAt");

CREATE TABLE "IndexedEventArchive" (
  "id" TEXT NOT NULL,
  "contractId" TEXT NOT NULL,
  "ledger" INTEGER NOT NULL,
  "txHash" TEXT NOT NULL,
  "eventIndex" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "processedAt" TIMESTAMP(3) NOT NULL,
  "archivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "IndexedEventArchive_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "IndexedEventArchive_contractId_txHash_eventIndex_key"
  ON "IndexedEventArchive"("contractId", "txHash", "eventIndex");

CREATE INDEX "IndexedEventArchive_contractId_ledger_idx"
  ON "IndexedEventArchive"("contractId", "ledger");

CREATE INDEX "IndexedEventArchive_archivedAt_idx"
  ON "IndexedEventArchive"("archivedAt");

CREATE INDEX "Notification_readAt_idx"
  ON "Notification"("readAt");

CREATE INDEX "WalletNonce_expiresAt_idx"
  ON "WalletNonce"("expiresAt");
