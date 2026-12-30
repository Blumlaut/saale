"use client";

import { useCallback, useState } from "react";
import { toast } from "sonner";
import { postJson } from "@/lib/http";

/**
 * What the panel sends to `POST /api/coder/sessions/:id/git`.
 *
 * The server validates this again; the shape here only keeps the caller honest
 * about which actions exist.
 */
export type GitActionRequest =
  | { action: "fetch" }
  | { action: "pull"; rebase?: boolean }
  | { action: "push" }
  | { action: "commit"; message: string; amend?: boolean; push?: boolean }
  | { action: "stage"; paths?: string[] }
  | { action: "unstage"; paths?: string[] }
  | { action: "discard"; paths: string[] }
  | { action: "branch"; name: string; create?: boolean }
  | { action: "stash" }
  | { action: "stash-pop" }
  | { action: "undo-commit" };

/** The toast copy per action, so a button only says what it is doing. */
const DONE: Record<GitActionRequest["action"], string> = {
  fetch: "Updates downloaded",
  pull: "Updates downloaded",
  push: "Changes sent",
  commit: "Changes saved",
  stage: "Changes ready to save",
  unstage: "Changes taken off the save list",
  discard: "Changes discarded",
  branch: "Switched branches",
  stash: "Changes put aside",
  "stash-pop": "Put-aside changes restored",
  "undo-commit": "Last save undone",
};

/** What a failed action says, in the same words as the button. */
const FAILED: Record<GitActionRequest["action"], string> = {
  fetch: "Could not download updates",
  pull: "Could not download updates",
  push: "Could not send changes",
  commit: "Could not save changes",
  stage: "Could not prepare changes",
  unstage: "Could not remove changes from the save list",
  discard: "Could not discard changes",
  branch: "Could not switch branches",
  stash: "Could not put changes aside",
  "stash-pop": "Could not restore put-aside changes",
  "undo-commit": "Could not undo the last save",
};

/**
 * The panel's git buttons.
 *
 * One action at a time: the row that asked shows a spinner, every other button
 * is disabled, and the poll refresh runs afterwards either way so the panel
 * never shows a tree from before the command.
 */
export function useGitActions(sessionId: string, onDone: () => void) {
  const [running, setRunning] = useState<{ action: string; paths: string[] } | null>(null);

  const run = useCallback(
    async (body: GitActionRequest, done = DONE[body.action]): Promise<boolean> => {
      setRunning({
        action: body.action,
        paths: "paths" in body ? (body.paths ?? []) : [],
      });
      try {
        await postJson(`/api/coder/sessions/${encodeURIComponent(sessionId)}/git`, body);
        toast.success(done);
        return true;
      } catch (err) {
        console.error(`git ${body.action} failed for ${sessionId}:`, err);
        const message = err instanceof Error ? err.message : "Could not run that git command";
        toast.error(FAILED[body.action], { description: message.slice(0, 300) });
        return false;
      } finally {
        setRunning(null);
        onDone();
      }
    },
    [sessionId, onDone],
  );

  /** Whether the button for this action, on this path, is the one running. */
  const isRunning = useCallback(
    (action: GitActionRequest["action"], path?: string) =>
      running?.action === action && (path === undefined || running.paths.includes(path)),
    [running],
  );

  return { run, busy: running !== null, isRunning };
}
