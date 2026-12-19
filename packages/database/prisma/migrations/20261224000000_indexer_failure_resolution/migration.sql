-- Resolution metadata lives next to the failure instead of overwriting
-- "reason". Both columns are nullable so existing rows stay valid.
ALTER TABLE "IndexerFailure"
ADD COLUMN "resolutionNote" TEXT,
ADD COLUMN "resolvedBy" TEXT;
