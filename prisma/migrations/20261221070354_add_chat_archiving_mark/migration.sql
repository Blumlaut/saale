-- A chat an archive is working on stays in the list, greyed, until it lands.
ALTER TABLE "ChatSession" ADD COLUMN IF NOT EXISTS "archivingAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "archivingForce" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS "ChatSession_archivingAt_idx" ON "ChatSession"("archivingAt");
