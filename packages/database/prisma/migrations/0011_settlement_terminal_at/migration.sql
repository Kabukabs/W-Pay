-- Park non-retryable settlement failures until an operator explicitly retries
-- the batch, instead of overloading NULL nextAttemptAt as both "ready" and "parked".
ALTER TABLE "SettlementWindow"
  ADD COLUMN "terminalAt" TIMESTAMP(3);

DROP INDEX IF EXISTS "SettlementWindow_auto_status_nextAttemptAt_idx";

CREATE INDEX "SettlementWindow_auto_status_terminalAt_nextAttemptAt_idx"
  ON "SettlementWindow"("auto", "status", "terminalAt", "nextAttemptAt");
