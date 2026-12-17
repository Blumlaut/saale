-- Labels an issue must carry to be auto-triaged; empty keeps every open issue.
ALTER TABLE "CoderProject" ADD COLUMN IF NOT EXISTS "triageLabels" TEXT[] DEFAULT ARRAY[]::TEXT[];
