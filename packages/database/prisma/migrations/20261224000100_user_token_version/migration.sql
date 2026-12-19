-- Access-token revocation: tokens carry the user's tokenVersion and are
-- rejected after it is bumped (logout-all, refresh reuse, password change).
ALTER TABLE "User" ADD COLUMN "tokenVersion" INTEGER NOT NULL DEFAULT 0;
