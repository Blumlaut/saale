-- A project's MCP servers: an McpServer row with a projectId only connects in
-- that project's chats. Null keeps the regular, account-wide behaviour.

ALTER TABLE "McpServer" ADD COLUMN IF NOT EXISTS "projectId" TEXT;

CREATE INDEX IF NOT EXISTS "McpServer_projectId_idx" ON "McpServer"("projectId");

DO $$ BEGIN
  ALTER TABLE "McpServer" ADD CONSTRAINT "McpServer_projectId_fkey"
    FOREIGN KEY ("projectId") REFERENCES "CoderProject"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;