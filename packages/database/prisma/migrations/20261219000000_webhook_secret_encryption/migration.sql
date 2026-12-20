ALTER TABLE "WebhookEndpoint"
  ALTER COLUMN "secret" DROP NOT NULL,
  ADD COLUMN "secretCiphertext" TEXT,
  ADD COLUMN "secretIv" TEXT,
  ADD COLUMN "secretTag" TEXT,
  ADD COLUMN "secretKeyVersion" TEXT,
  ADD COLUMN "previousSecretCiphertext" TEXT,
  ADD COLUMN "previousSecretIv" TEXT,
  ADD COLUMN "previousSecretTag" TEXT,
  ADD COLUMN "previousSecretKeyVersion" TEXT,
  ADD COLUMN "previousSecretExpiresAt" TIMESTAMP(3),
  ADD COLUMN "deletedAt" TIMESTAMP(3);

CREATE INDEX "WebhookEndpoint_deletedAt_idx" ON "WebhookEndpoint"("deletedAt");
