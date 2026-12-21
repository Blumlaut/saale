-- A renewal failure stays on the linked account so the card can say why.
ALTER TABLE "GithubUserToken" ADD COLUMN IF NOT EXISTS "refreshError" TEXT,
ADD COLUMN IF NOT EXISTS "refreshErrorAt" TIMESTAMP(3);
