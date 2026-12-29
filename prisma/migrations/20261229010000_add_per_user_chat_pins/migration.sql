-- Per-viewer chat pins. Existing owner pins move here before the global column
-- goes, so a member pinning a shared project chat never moves it for the owner.

CREATE TABLE IF NOT EXISTS "ChatSessionPin" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChatSessionPin_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ChatSessionPin_sessionId_userId_key" ON "ChatSessionPin"("sessionId", "userId");
CREATE INDEX IF NOT EXISTS "ChatSessionPin_userId_idx" ON "ChatSessionPin"("userId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ChatSessionPin_sessionId_fkey') THEN
    ALTER TABLE "ChatSessionPin" ADD CONSTRAINT "ChatSessionPin_sessionId_fkey"
      FOREIGN KEY ("sessionId") REFERENCES "ChatSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ChatSessionPin_userId_fkey') THEN
    ALTER TABLE "ChatSessionPin" ADD CONSTRAINT "ChatSessionPin_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'ChatSession'
      AND column_name = 'pinned'
  ) THEN
    INSERT INTO "ChatSessionPin" ("id", "sessionId", "userId", "createdAt")
    SELECT substr(md5(c."id" || ':' || gen_random_uuid()::text), 1, 12), c."id", c."userId", CURRENT_TIMESTAMP
    FROM "ChatSession" c
    WHERE c."pinned" = true
    ON CONFLICT ("sessionId", "userId") DO NOTHING;
  END IF;
END $$;

ALTER TABLE "ChatSession" DROP COLUMN IF EXISTS "pinned";
