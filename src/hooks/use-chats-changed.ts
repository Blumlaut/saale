import { useEffect } from "react";
import { CHAT_SESSIONS_CHANGED_EVENT } from "@/lib/chat/session-events";

/** How often an open list re-reads itself while the tab is visible. */
export const CHATS_POLL_MS = 20_000;

/**
 * The one subscription every list of chats uses.
 *
 * A change any of them makes is broadcast, so the others read again at once.
 * The poll and the focus re-read carry what no client can see: a watcher fire, a
 * chat started on another device, a report a background child posted into a chat
 * this tab never opened.
 *
 * `refresh` has to be stable (a `useCallback`), or every render resubscribes.
 */
export function useChatsChanged(refresh: () => void): void {
  useEffect(() => {
    const reread = () => void refresh();
    const interval = setInterval(() => {
      if (document.visibilityState === "visible") reread();
    }, CHATS_POLL_MS);

    window.addEventListener(CHAT_SESSIONS_CHANGED_EVENT, reread);
    window.addEventListener("focus", reread);
    return () => {
      clearInterval(interval);
      window.removeEventListener(CHAT_SESSIONS_CHANGED_EVENT, reread);
      window.removeEventListener("focus", reread);
    };
  }, [refresh]);
}
