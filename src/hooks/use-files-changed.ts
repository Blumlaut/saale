import { useEffect } from "react";

import { FILES_CHANGED_EVENT } from "@/lib/files/events";

/** How often an open view re-reads while the tab is visible. */
export const FILES_POLL_MS = 20_000;

/**
 * The one subscription every open file and every file list uses.
 *
 * Three things can write a file under a view: the chat beside it, another
 * surface in the same tab, and something no client sees — a terminal in a
 * checkout, another device, a watcher. The first two broadcast, the window
 * coming back catches the rest, and the poll covers a write while the user
 * watches.
 *
 * `refresh` has to be stable (a `useCallback`), or every render resubscribes.
 *
 * A list of files passes `poll: false`: a listing that dims itself every twenty
 * seconds to look again reads as a flicker, and the file in front of the user is
 * the one that has to be right.
 */
export function useFilesChanged(refresh: () => void, options: { poll?: boolean } = {}): void {
  const poll = options.poll ?? true;

  useEffect(() => {
    const reread = () => refresh();
    const interval = poll
      ? setInterval(() => {
          if (document.visibilityState === "visible") reread();
        }, FILES_POLL_MS)
      : null;

    window.addEventListener(FILES_CHANGED_EVENT, reread);
    window.addEventListener("focus", reread);
    return () => {
      if (interval) clearInterval(interval);
      window.removeEventListener(FILES_CHANGED_EVENT, reread);
      window.removeEventListener("focus", reread);
    };
  }, [refresh, poll]);
}
