-- Cowork: project members, shared-chat attribution and per-viewer read marks.
-- The trigram indexes live in their own migrations and are not in schema.prisma,
-- so this one must not let Prisma's diff drop them.

ALTER TABLE "ChatMessage" ADD COLUMN IF NOT EXISTS "senderId" TEXT;
ALTER TABLE "ChatSession" ADD COLUMN IF NOT EXISTS "createdById" TEXT;

CREATE TABLE IF NOT EXISTS "CoderProjectMember" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CoderProjectMember_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "ChatSessionSeen" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "lastSeenAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChatSessionSeen_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "CoderProjectMember_userId_idx" ON "CoderProjectMember"("userId");
CREATE UNIQUE INDEX IF NOT EXISTS "CoderProjectMember_projectId_userId_key" ON "CoderProjectMember"("projectId", "userId");
CREATE INDEX IF NOT EXISTS "ChatSessionSeen_userId_idx" ON "ChatSessionSeen"("userId");
CREATE UNIQUE INDEX IF NOT EXISTS "ChatSessionSeen_sessionId_userId_key" ON "ChatSessionSeen"("sessionId", "userId");
CREATE INDEX IF NOT EXISTS "ChatMessage_sessionId_senderId_idx" ON "ChatMessage"("sessionId", "senderId");
CREATE INDEX IF NOT EXISTS "ChatSession_createdById_idx" ON "ChatSession"("createdById");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ChatSession_createdById_fkey') THEN
    ALTER TABLE "ChatSession" ADD CONSTRAINT "ChatSession_createdById_fkey"
      FOREIGN KEY ("createdById") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CoderProjectMember_projectId_fkey') THEN
    ALTER TABLE "CoderProjectMember" ADD CONSTRAINT "CoderProjectMember_projectId_fkey"
      FOREIGN KEY ("projectId") REFERENCES "CoderProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CoderProjectMember_userId_fkey') THEN
    ALTER TABLE "CoderProjectMember" ADD CONSTRAINT "CoderProjectMember_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ChatMessage_senderId_fkey') THEN
    ALTER TABLE "ChatMessage" ADD CONSTRAINT "ChatMessage_senderId_fkey"
      FOREIGN KEY ("senderId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ChatSessionSeen_sessionId_fkey') THEN
    ALTER TABLE "ChatSessionSeen" ADD CONSTRAINT "ChatSessionSeen_sessionId_fkey"
      FOREIGN KEY ("sessionId") REFERENCES "ChatSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ChatSessionSeen_userId_fkey') THEN
    ALTER TABLE "ChatSessionSeen" ADD CONSTRAINT "ChatSessionSeen_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
