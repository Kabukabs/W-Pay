-- AlterTable: track rotation timestamp separately from revocation for bounded
-- concurrent refresh duplicate handling (#119).
ALTER TABLE "RefreshToken" ADD COLUMN "rotatedAt" TIMESTAMP(3);
