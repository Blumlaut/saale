-- Manual order in the projects index (smaller = first). New rows take the
-- smallest order available, so a fresh project lands at the top of its kind.
ALTER TABLE "CoderProject" ADD COLUMN IF NOT EXISTS "order" INTEGER NOT NULL DEFAULT 0;

-- Backfill from the visible order: most recently updated first, 0-based.
UPDATE "CoderProject" p
SET "order" = t.rn
FROM (
  SELECT "id", ROW_NUMBER() OVER (ORDER BY "updatedAt" DESC) - 1 AS rn
  FROM "CoderProject"
) t
WHERE p."id" = t."id";
