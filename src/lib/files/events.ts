/**
 * The one signal that a file may have changed on disk.
 *
 * A chat writes the documents beside it, and a view that reads a file only when
 * it opens goes stale while the agent works. Anything that knows a write
 * happened ends in one place, `broadcastFilesChanged`, and every open view reads
 * again through `useFilesChanged`.
 *
 * No React and no fetch call: the chat stream dispatches it, plain modules and
 * components both listen.
 */

/** Broadcast once a turn or a write has landed. */
export const FILES_CHANGED_EVENT = "files-changed";

/** Tell every open view that a file may have changed underneath it. */
export function broadcastFilesChanged(): void {
  // A run outside a browser has no view to tell.
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(FILES_CHANGED_EVENT));
}

/** Tools that write into the workspace, so a listing reads again after them. */
const WORKSPACE_WRITE_TOOLS = new Set(["write", "edit", "bash"]);

/** Whether a finished tool may have written a file in the workspace. */
export function toolWritesWorkspace(toolName: string | undefined): boolean {
  return Boolean(toolName && WORKSPACE_WRITE_TOOLS.has(toolName));
}

/**
 * Broadcast for a tool that may have written a file, when the caller cannot
 * wait for the turn boundary.
 */
export function broadcastFilesChangedAfterTool(toolName: string | undefined): void {
  if (!toolWritesWorkspace(toolName)) return;
  broadcastFilesChanged();
}
