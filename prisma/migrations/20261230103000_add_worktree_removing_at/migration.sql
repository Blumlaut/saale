-- Lease of the pass that is deleting a checkout, so only one removal runs at a
-- time and a mark left by a process that died can be taken over.

ALTER TABLE "CoderWorktree" ADD COLUMN IF NOT EXISTS "removingAt" TIMESTAMP(3);
