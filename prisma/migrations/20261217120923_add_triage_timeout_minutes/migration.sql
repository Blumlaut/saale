-- A triage run gets a time limit; existing projects keep the 15 minute default.
ALTER TABLE "CoderProject" ADD COLUMN IF NOT EXISTS "triageTimeoutMinutes" INTEGER NOT NULL DEFAULT 15;
