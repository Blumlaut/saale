/**
 * The one signal that a chat row changed.
 *
 * A chat's row carries more than its title: its pin, its watcher mark, whether
 * the server is removing it, how many children it started. Each of those used to
 * have an event, a listener in every list and a broadcast the writing feature had
 * to remember, and a feature that forgot one left the lists showing a chat that
 * had moved on.
 *
 * Now any write that touches a chat row ends in one place, `broadcastChatsChanged`,
 * and every list reads the sessions again through `useChatsChanged`. A new fact
 * on a row needs nothing here.
 */

/** Broadcast once, after the server has the change. */
export const CHAT_SESSIONS_CHANGED_EVENT = "chat-sessions-changed";

/** Tell every list of chats that a row changed and it should read itself again. */
export function broadcastChatsChanged(): void {
  window.dispatchEvent(new CustomEvent(CHAT_SESSIONS_CHANGED_EVENT));
}
