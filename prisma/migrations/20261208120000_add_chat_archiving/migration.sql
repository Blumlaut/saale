-- Archiving. Null keeps every existing chat live, so a deploy hides nothing.
ALTER TABLE "ChatSession" ADD COLUMN IF NOT EXISTS "archivedAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "ChatSession_userId_archivedAt_idx" ON "ChatSession"("userId", "archivedAt");

-- Auto-archive is on at 30 idle days. Retention stays off until someone asks:
-- 0 keeps archived chats forever, and on the admin row it leaves the window to
-- each account.
ALTER TABLE "AppSettings" ADD COLUMN IF NOT EXISTS "autoArchiveDays" INTEGER NOT NULL DEFAULT 30;
ALTER TABLE "AppSettings" ADD COLUMN IF NOT EXISTS "archivedRetentionDays" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "admin_settings" ADD COLUMN IF NOT EXISTS "archivedRetentionDays" INTEGER NOT NULL DEFAULT 0;
