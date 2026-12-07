/**
 * Which group a chat row belongs to.
 *
 * The list is pinned chats first and everything else under them; chats nobody
 * wrote in for a while move to the archive on their own, which the list reads
 * as a second page rather than a cut of this one.
 */

export interface SessionPin {
  pinned?: boolean | null;
}

/**
 * Lifts the pinned chats out of the list. They sit at the top of the sidebar,
 * so a collapsed group or a long list can never bury them.
 */
export function splitPinnedSessions<T extends SessionPin>(
  sessions: T[],
): { pinned: T[]; unpinned: T[] } {
  const pinned: T[] = [];
  const unpinned: T[] = [];

  for (const session of sessions) {
    if (session.pinned) pinned.push(session);
    else unpinned.push(session);
  }

  return { pinned, unpinned };
}
