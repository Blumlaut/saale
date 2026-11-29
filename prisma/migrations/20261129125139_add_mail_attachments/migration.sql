-- What a message's attachments are: name, type, size and where the bytes sit
-- in the user's workspace. Read when the body is fetched, so a message nobody
-- has opened carries none yet.
ALTER TABLE "EmailMessage" ADD COLUMN IF NOT EXISTS "attachments" JSONB;
