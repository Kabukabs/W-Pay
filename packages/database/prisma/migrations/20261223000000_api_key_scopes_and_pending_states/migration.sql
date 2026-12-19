-- API keys gain explicit scopes. Existing keys are backfilled with the
-- least-privilege read-only scope set so no existing credential keeps implicit
-- write access. New keys receive scopes chosen by the caller (or the documented
-- read-only default) from the API.
ALTER TABLE "ApiKey"
ADD COLUMN "scopes" TEXT[] NOT NULL DEFAULT ARRAY[
  'profile:read',
  'merchants:read',
  'payments:read',
  'invoices:read',
  'payment-links:read',
  'escrows:read',
  'refunds:read',
  'subscriptions:read',
  'settlements:read',
  'treasury:read',
  'webhooks:read',
  'notifications:read',
  'analytics:read'
]::TEXT[];

-- The default exists only to backfill existing keys; new keys always set their
-- scopes explicitly, matching the Prisma schema.
ALTER TABLE "ApiKey" ALTER COLUMN "scopes" DROP DEFAULT;

-- Pending lifecycle states: rows are created only after an intent is built and
-- become usable/open only when the indexer confirms the on-chain event.
ALTER TYPE "SubscriptionStatus" ADD VALUE IF NOT EXISTS 'PENDING';
ALTER TYPE "SettlementStatus" ADD VALUE IF NOT EXISTS 'PENDING';
