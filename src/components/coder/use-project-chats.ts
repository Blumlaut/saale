"use client";

import { useEffect, useState } from "react";
import { fetchJson } from "@/lib/http";
import { useListRefresh } from "./use-coder-data";

/** One chat, as the documents rail lists it. */
export interface ProjectChat {
  id: string;
  title: string;
  lastActivityAt: string;
  /** Activity since the user last had the chat on screen. */
  unread: boolean;
}

/** What `GET /api/chat/sessions?projectId=` answers, narrowed to the rows. */
interface SessionListResponse {
  sessions: { id: string; title: string; lastActivityAt: string; unread: boolean }[];
}

/**
 * A project's chats, kept live.
 *
 * They change while the rail is open: a chat started from the folder, a title
 * the server assigned after the first message, a rename in the chat's own
 * header. Every write to a chat row broadcasts, and `useListRefresh` turns that,
 * the window focus and its poll into a re-read, the same signal every other list
 * of chats uses. `initial` is what the project read answered, so the list is
 * never empty while the first read lands.
 */
export function useProjectChats(projectId: string, initial: ProjectChat[]): ProjectChat[] {
  const [chats, setChats] = useState(initial);
  const refreshKey = useListRefresh(projectId);

  useEffect(() => {
    let cancelled = false;
    fetchJson<SessionListResponse>(`/api/chat/sessions?projectId=${encodeURIComponent(projectId)}`)
      .then((body) => {
        if (cancelled) return;
        setChats(
          body.sessions.map((session) => ({
            id: session.id,
            title: session.title,
            lastActivityAt: session.lastActivityAt,
            unread: session.unread,
          })),
        );
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        console.error(`Failed to read the chats of ${projectId}:`, err);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, refreshKey]);

  return chats;
}
