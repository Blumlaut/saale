-- Saale's reading of a GitHub issue, and what a project needs to run one.
-- Triage starts off, so every existing project is unchanged.

ALTER TABLE "CoderProject" ADD COLUMN IF NOT EXISTS "triageEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "CoderProject" ADD COLUMN IF NOT EXISTS "triageModel" VARCHAR(200);

CREATE TABLE IF NOT EXISTS "CoderIssueTriage" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "kind" VARCHAR(8) NOT NULL,
    "number" INTEGER NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'pending',
    "sourceUpdatedAt" TIMESTAMP(3) NOT NULL,
    "model" VARCHAR(200),
    "result" JSONB,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CoderIssueTriage_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "CoderIssueTriage_projectId_idx" ON "CoderIssueTriage"("projectId");

CREATE UNIQUE INDEX IF NOT EXISTS "CoderIssueTriage_projectId_kind_number_key" ON "CoderIssueTriage"("projectId", "kind", "number");

DO $$ BEGIN
  ALTER TABLE "CoderIssueTriage" ADD CONSTRAINT "CoderIssueTriage_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "CoderProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
