-- Issues and pull requests a user pinned to a code project's rail.

CREATE TABLE IF NOT EXISTS "CoderPinnedThread" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "kind" VARCHAR(8) NOT NULL,
    "number" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CoderPinnedThread_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "CoderPinnedThread_projectId_idx" ON "CoderPinnedThread"("projectId");

CREATE UNIQUE INDEX IF NOT EXISTS "CoderPinnedThread_projectId_kind_number_key" ON "CoderPinnedThread"("projectId", "kind", "number");

DO $$ BEGIN
  ALTER TABLE "CoderPinnedThread" ADD CONSTRAINT "CoderPinnedThread_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "CoderProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
