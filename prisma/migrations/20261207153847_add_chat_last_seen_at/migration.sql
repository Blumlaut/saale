-- AlterTable
ALTER TABLE "ChatSession" ADD COLUMN IF NOT EXISTS "lastSeenAt" TIMESTAMP(3);

-- Backfill: every existing chat counts as seen, so no list lights up on deploy.
UPDATE "ChatSession" SET "lastSeenAt" = "lastActivityAt" WHERE "lastSeenAt" IS NULL;
