-- A subagent is a chat of its own: it names the chat that started it, the role
-- it runs as, and how deep it sits in a chain.
ALTER TABLE "ChatSession"
  ADD COLUMN IF NOT EXISTS "parentSessionId" TEXT,
  ADD COLUMN IF NOT EXISTS "agentRole" TEXT,
  ADD COLUMN IF NOT EXISTS "runDepth" INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS "ChatSession_parentSessionId_idx" ON "ChatSession"("parentSessionId");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ChatSession_parentSessionId_fkey') THEN
    ALTER TABLE "ChatSession"
      ADD CONSTRAINT "ChatSession_parentSessionId_fkey"
      FOREIGN KEY ("parentSessionId") REFERENCES "ChatSession"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
