-- One live Telegram link code per user, so a second Link press replaces the first.
DELETE FROM "TelegramLinkCode" a
USING "TelegramLinkCode" b
WHERE a."userId" = b."userId"
  AND (a."createdAt" < b."createdAt" OR (a."createdAt" = b."createdAt" AND a."id" < b."id"));

CREATE UNIQUE INDEX IF NOT EXISTS "TelegramLinkCode_userId_key" ON "TelegramLinkCode"("userId");
