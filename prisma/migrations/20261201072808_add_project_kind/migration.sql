-- A project is either code (a checkout with branches and pull requests) or
-- documents (a folder of docs its chats share). Existing projects are code.
ALTER TABLE "CoderProject" ADD COLUMN IF NOT EXISTS "kind" VARCHAR(16) NOT NULL DEFAULT 'code';
