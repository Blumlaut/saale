-- Which tool categories a project's chats start with. Null keeps the coder
-- defaults, so every existing project is unchanged.
ALTER TABLE "CoderProject" ADD COLUMN IF NOT EXISTS "toolConfig" JSONB;
