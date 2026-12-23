/**
 * What the Next server does before it answers anything.
 *
 * The workspaces volume still holds directories named by the old
 * `user-<userId>` scheme on a deployment that predates the short keys. They are
 * moved here, not by an operator: a request served first would create the new
 * directory beside the old one and split a user's files. `register` is the one
 * hook that completes before the server is ready to handle requests.
 *
 * A start also means the previous process's chat runs are gone (see
 * `resume-interrupted-runs.ts`), so those are picked back up here, once the rest
 * of the stack has had a moment to come up. Chat deletions and archives that
 * were marked and never finished get a sweep of their own.
 *
 * The worker and the sandbox service do the same thing on their own startup;
 * the migration is idempotent and safe to run concurrently.
 */

export async function register(): Promise<void> {
  // Only the node runtime has the volume mounted.
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { migrateWorkspaceIdentitiesOnBoot } = await import("@/lib/sandbox/legacy-identities");
  await migrateWorkspaceIdentitiesOnBoot("web");

  const { migratePiSessionDirsOnBoot } = await import("@/lib/pi/legacy-session-dirs");
  await migratePiSessionDirsOnBoot("web");

  // The pass loads Pi and the tool registry when it has a run to resume, so
  // boot waits for none of it.
  const { scheduleInterruptedRunRecovery } = await import("@/lib/chat/resume-interrupted-runs");
  scheduleInterruptedRunRecovery();

  const { startDeleteSweep } = await import("@/lib/chat/delete-runner");
  startDeleteSweep();

  const { startArchiveSweep } = await import("@/lib/chat/archive-runner");
  startArchiveSweep();

  const { scheduleStaleReferenceSweep } = await import("@/lib/providers/references");
  scheduleStaleReferenceSweep();
}
