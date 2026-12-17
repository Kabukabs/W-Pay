-- DropIndex
DROP INDEX IF EXISTS "SettlementWindow_auto_status_nextAttemptAt_idx";

-- AlterTable
ALTER TABLE "SettlementWindow"
ADD COLUMN "autoRetryable" BOOLEAN NOT NULL DEFAULT true;

-- CreateIndex
CREATE INDEX "SettlementWindow_auto_status_autoRetryable_nextAttemptAt_idx"
ON "SettlementWindow"("auto", "status", "autoRetryable", "nextAttemptAt");

-- CreateTable
CREATE TABLE "IndexerGap" (
  "id" TEXT NOT NULL,
  "contractId" TEXT NOT NULL,
  "requestedStartLedger" INTEGER NOT NULL,
  "retainedOldestLedger" INTEGER NOT NULL,
  "retainedLatestLedger" INTEGER NOT NULL,
  "reason" TEXT NOT NULL,
  "detectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "resolvedAt" TIMESTAMP(3),
  "resolvedBy" TEXT,
  "resolutionNote" TEXT,

  CONSTRAINT "IndexerGap_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "IndexerGap_contractId_requestedStartLedger_retainedOldestLedger_key"
ON "IndexerGap"("contractId", "requestedStartLedger", "retainedOldestLedger");

-- CreateIndex
CREATE INDEX "IndexerGap_resolvedAt_detectedAt_idx" ON "IndexerGap"("resolvedAt", "detectedAt");

-- CreateIndex
CREATE INDEX "IndexerGap_contractId_resolvedAt_idx" ON "IndexerGap"("contractId", "resolvedAt");
