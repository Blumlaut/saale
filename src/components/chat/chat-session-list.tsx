"use client";

import { Fragment, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Spinner } from "@/components/ui/spinner";
import { PinnedChatGroup, ChatListRow, WatcherChatBadge } from "@/components/chat/chat-list";
import { SubagentRows } from "@/components/chat/subagent-rows";
import { SubagentDeleteDialog } from "@/components/chat/subagent-delete-dialog";
import { useOnResume } from "@/hooks/use-on-resume";
import { useRowWorkPoll } from "@/hooks/use-row-work-poll";
import { useChatsChanged } from "@/hooks/use-chats-changed";
import { useFeature } from "@/components/providers/features-provider";
import { fetchJson } from "@/lib/http";
import { chatHref as chatPageHref } from "@/lib/chat/chat-href";
import { saveChatPin } from "@/lib/chat/pin";
import { ChatErrorDialog, type ChatActionError } from "@/components/chat/chat-error-dialog";
import { deleteFailure, requestChatDelete, requestSubagentDelete } from "@/lib/chat/delete-chat";
import {
  archiveFailure,
  requestChatArchive,
  type ArchiveChatsResponse,
} from "@/lib/chat/archive-chat";
import { ForceDeleteDialog } from "@/components/shared/force-delete-dialog";
import { isForcedRetryRefusal } from "@/lib/coder/force-delete";
import type { ChatParticipant } from "@/lib/cowork/types";
import { Archive, Trash2, Ghost, GitBranch, ChevronRight, Radar, X } from "lucide-react";

/**
 * A chat list, the same in the chat view and in a coder project's rail.
 *
 * The two read the same endpoint (a project's chats are the same rows, with a
 * `projectId`), so a row opens, pins, picks, archives and deletes the same way
 * in both. The hook holds the list, its dialogs and its selection; the pieces
 * here draw them, and each host places its own header around them.
 */

export interface ChatSession {
  id: string;
  title: string;
  temporary?: boolean;
  pinned?: boolean;
  messageCount?: number;
  watcherCount?: number;
  updatedAt?: string;
  lastActivityAt?: string;
  isGenerating?: boolean;
  /** Activity since the user last had the chat on screen. */
  unread?: boolean;
  /** The server is removing this chat, so the row is greyed and goes nowhere. */
  deleting?: boolean;
  /** An archive request is in flight for this chat, which greys it the same way. */
  archiving?: boolean;
  /** Why the last delete of this chat stopped, which the row marks in red. */
  deleteError?: string | null;
  deleteErrorCode?: string | null;
  /** Why the last archive of this chat stopped, which the row marks the same way. */
  archiveError?: string | null;
  archiveErrorCode?: string | null;
  forkedFromSessionId?: string;
  /** "watcher" for a chat a watcher fire opened. */
  origin?: string;
  /** The checkout a coder chat runs in. */
  worktree?: { branch: string } | null;
  /** How many child chats this one started. */
  subagentCount?: number;
  /** The chat sits behind the archive's fold. */
  archived?: boolean;
  /** Whether it can come back out. False for a project chat, whose checkout is gone. */
  canUnarchive?: boolean;
  /** Other accounts that posted here, most recent first. Empty on a chat only the owner wrote in. */
  participants?: ChatParticipant[];
  /** The viewer may delete and archive this chat. False for a member's row another account owns. */
  canManage?: boolean;
}

/** The project a coder chat list belongs to, as its header names it. */
export interface ChatProjectHeader {
  id: string;
  name: string;
  slug: string;
  defaultBranch: string;
}

/** A delete waiting for the user's answer. */
export type PendingDelete =
  { kind: "chats"; ids: string[] } | { kind: "subagents"; sessionId: string; count: number };

/** An archive stopped by a checkout holding work nobody else has. */
export interface PendingArchive {
  ids: string[];
  title: string;
  reason: string;
}

export interface ChatSessionListOptions {
  /** Set for a coder project's chats. */
  projectId?: string | undefined;
  /** The chat on screen, marked and re-read when it changes. */
  activeSessionId?: string | undefined;
  /** Rows the page already had, so a rail's first paint is not empty. */
  initialSessions?: readonly ChatSession[] | undefined;
  /** A row's page, for a rail that carries its own query string. */
  chatHref?: ((id: string) => string) | undefined;
}

/** Everything the list's rows, selection bar and dialogs draw from. */
export interface ChatSessionList {
  activeSessionId?: string | undefined;
  sessions: ChatSession[];
  header: ChatProjectHeader | null;
  loading: boolean;
  pinned: ChatSession[];
  unpinned: ChatSession[];
  hrefFor: (id: string) => string;
  archivedCount: number;
  archivedSessions: ChatSession[];
  archivedOpen: boolean;
  archivedLoading: boolean;
  openArchived: (open: boolean) => void;
  selecting: boolean;
  selectedIds: ReadonlySet<string>;
  selectedSessions: ChatSession[];
  toggleSelect: (id: string) => void;
  startSelect: (id: string) => void;
  clearSelection: () => void;
  togglePin: (id: string, pinned: boolean) => void;
  archiveChats: (chats: ChatSession[]) => void;
  unarchiveChat: (session: ChatSession) => void;
  askDelete: (ids: string[]) => void;
  askDeleteSubagents: (sessionId: string, count: number) => void;
  setSubagentCount: (sessionId: string, count: number) => void;
  pendingDelete: PendingDelete | null;
  dismissDelete: () => void;
  confirmDeleteChats: (force: boolean) => Promise<void>;
  confirmDeleteSubagents: () => Promise<void>;
  pendingArchive: PendingArchive | null;
  dismissArchive: () => void;
  confirmArchive: (force: boolean) => Promise<void>;
  actionError: (ChatActionError & { id: string }) | null;
  showError: (session: ChatSession) => void;
  dismissError: () => void;
  retryError: (force: boolean) => void;
}

/** How many children a chat started, which is what its fold and menu count. */
function subagentCountOf(session: ChatSession): number {
  return session.subagentCount ?? 0;
}

/** The same list with these rows marked (or unmarked) as on their way out. */
function markPending(
  sessions: ChatSession[],
  ids: ReadonlySet<string>,
  patch: Partial<ChatSession>,
): ChatSession[] {
  return sessions.map((session) => (ids.has(session.id) ? { ...session, ...patch } : session));
}

/** What stopped this chat's last delete or archive, and which action it names. */
function sessionError(session: ChatSession): ChatActionError | null {
  if (session.deleteError) {
    return {
      action: "delete",
      title: session.title,
      message: session.deleteError,
      code: session.deleteErrorCode,
    };
  }
  if (session.archiveError) {
    return {
      action: "archive",
      title: session.title,
      message: session.archiveError,
      code: session.archiveErrorCode,
    };
  }
  return null;
}

function watcherLabel(count: number): string {
  return `${count} ${count === 1 ? "watcher" : "watchers"} attached`;
}

function formatDate(dateStr: string) {
  const date = new Date(dateStr);
  const now = new Date();
  // a fresh chat can carry a timestamp a second ahead of this clock
  const diff = Math.max(0, now.getTime() - date.getTime());
  const days = Math.floor(diff / (1000 * 60 * 60 * 24));

  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days} days ago`;
  return date.toLocaleDateString();
}

/**
 * One user's chat list, kept live.
 *
 * A rename, a pin, an archive, a delete, a watcher, a chat that started a
 * child: every write to a chat row ends in one broadcast, and this list reads
 * again. The poll behind the subscription is what carries the ones no client
 * can see.
 */
export function useChatSessionList({
  projectId,
  activeSessionId,
  initialSessions,
  chatHref,
}: ChatSessionListOptions = {}): ChatSessionList {
  const router = useRouter();
  const [sessions, setSessions] = useState<ChatSession[]>(() => [...(initialSessions ?? [])]);
  const [header, setHeader] = useState<ChatProjectHeader | null>(null);
  const [loading, setLoading] = useState(initialSessions === undefined);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());
  // The archive behind the fold at the bottom of the list. It is read when the
  // fold is first opened: a list of every chat ever archived is not worth
  // carrying to show a row nobody asked for.
  const [archivedSessions, setArchivedSessions] = useState<ChatSession[]>([]);
  const [archivedCount, setArchivedCount] = useState(0);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [archivedLoading, setArchivedLoading] = useState(false);
  const archivedLoaded = useRef(false);
  // Work asked for here but not yet answered by the server. A refetch that
  // lands first answers with the old marks, and must not grey the row back.
  // Once the request settles, the server's mark is the answer, so the guard
  // drops at the next refetch instead of greying a row the server gave back.
  // A refetch started before the request settled may still be in flight when
  // it answers, and its rows predate the server's mark, so it carries the
  // fetch sequence it started at and only a fetch started after the answer
  // can drop the guard.
  const pendingDeleting = useRef(new Set<string>());
  const pendingArchiving = useRef(new Set<string>());
  const answeredWork = useRef(new Map<string, number>());
  const fetchSeq = useRef(0);
  // Why an archive stopped, kept here as well as on the row, so a reason the
  // server could not record still shows until the next attempt.
  const archiveFailures = useRef(new Map<string, { message: string; code?: string }>());

  // A refetched row keeps the busy mark the server has, or the one asked
  // for here while the request is still in flight.
  const keepWork = (row: ChatSession, seq: number): ChatSession => {
    const guard = (pending: Set<string>, serverBusy: boolean): boolean => {
      if (serverBusy) {
        pending.delete(row.id);
        answeredWork.current.delete(row.id);
        return true;
      }
      if (!pending.has(row.id)) return false;
      const answeredAt = answeredWork.current.get(row.id);
      if (answeredAt !== undefined && seq > answeredAt) {
        pending.delete(row.id);
        answeredWork.current.delete(row.id);
        return false;
      }
      return true;
    };
    const archiving = guard(pendingArchiving.current, row.archiving ?? false);
    const failure = archiveFailures.current.get(row.id);
    const failureShown = failure !== undefined && !archiving && row.archived !== true;
    return {
      ...row,
      deleting: guard(pendingDeleting.current, row.deleting ?? false),
      archiving,
      archiveError: row.archiveError ?? (failureShown ? failure.message : null),
      archiveErrorCode: row.archiveError
        ? (row.archiveErrorCode ?? null)
        : failureShown
          ? (failure.code ?? null)
          : null,
    };
  };

  // The request behind a pending mark has answered, so refetches follow
  // the server from here on.
  const answerWork = (ids: ReadonlySet<string>) => {
    for (const id of ids) answeredWork.current.set(id, fetchSeq.current);
  };
  // The delete waiting for an answer: chats, one from the row menu or several
  // from the selection bar, or every child of one chat.
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  // An archive a checkout refused, which the box asks about again.
  const [pendingArchive, setPendingArchive] = useState<PendingArchive | null>(null);
  // The chat a red mark was clicked on, and what stopped its delete or archive.
  const [actionError, setActionError] = useState<(ChatActionError & { id: string }) | null>(null);

  const listUrl = projectId
    ? `/api/chat/sessions?projectId=${encodeURIComponent(projectId)}`
    : "/api/chat/sessions";
  const archivedUrl = `${listUrl}${listUrl.includes("?") ? "&" : "?"}archived=1`;

  // No separate mode flag: a selection exists exactly as long as chats are
  // picked, so dropping the last one leaves the list back in its normal state.
  const selecting = selectedIds.size > 0;

  const fetchSessions = useCallback(async () => {
    const seq = ++fetchSeq.current;
    try {
      const data = await fetchJson<{
        sessions: ChatSession[];
        project?: ChatProjectHeader | null;
        archivedCount?: number;
      }>(listUrl);
      const next = data.sessions.map((row) => keepWork(row, seq));
      // A chat that left the list does not wear an old archive failure again.
      for (const id of archiveFailures.current.keys()) {
        if (!next.some((row) => row.id === id)) archiveFailures.current.delete(id);
      }
      setSessions(next);
      // A picked chat on its way out is not a pick any more: the row is
      // greyed, and the selection bar would offer it again.
      setSelectedIds(
        (prev) =>
          new Set(
            [...prev].filter((id) => {
              const row = next.find((candidate) => candidate.id === id);
              return row !== undefined && !row.deleting && !row.archiving;
            }),
          ),
      );
      setHeader(data.project ?? null);
      setArchivedCount(data.archivedCount ?? 0);
    } catch (err) {
      console.error("Failed to load chat sessions:", err);
    } finally {
      setLoading(false);
    }
  }, [listUrl]);

  const fetchArchived = useCallback(async () => {
    const seq = ++fetchSeq.current;
    setArchivedLoading(true);
    try {
      const data = await fetchJson<{ sessions: ChatSession[] }>(archivedUrl);
      setArchivedSessions(data.sessions.map((row) => keepWork(row, seq)));
      archivedLoaded.current = true;
    } catch (err) {
      console.error("Failed to load the archived chats:", err);
    } finally {
      setArchivedLoading(false);
    }
  }, [archivedUrl]);

  useEffect(() => {
    fetchSessions();
  }, [fetchSessions, activeSessionId]); // refetch when active session changes

  // A suspended app comes back to whatever the list looked like when it was
  // last on screen. anything said or finished elsewhere is new.
  useOnResume(() => {
    void fetchSessions();
  });

  const refreshLists = useCallback(() => {
    void fetchSessions();
    if (archivedLoaded.current) void fetchArchived();
  }, [fetchSessions, fetchArchived]);
  useChatsChanged(refreshLists);

  // Escape is the keyboard way out, next to the selection bar's ✕.
  useEffect(() => {
    if (!selecting) return;
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSelectedIds(new Set());
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [selecting]);

  // A chat on its way out, or into the archive, leaves the list when the server
  // has finished, not when the request lands, so the row is asked about until
  // it is done. That row can be in the archive as well as in the list.
  useRowWorkPoll(
    sessions.some((session) => session.deleting || session.archiving) ||
      archivedSessions.some((session) => session.deleting || session.archiving),
    refreshLists,
  );

  const hrefFor = useCallback(
    (id: string) => {
      // A rail may carry its own query string; every other row uses the shared rule.
      if (chatHref) return chatHref(id);
      return chatPageHref(projectId ?? null, id);
    },
    [chatHref, projectId],
  );

  // One delete for one or many: the endpoint takes a list, and a failed single
  // delete reports like a failed batch.
  const deleteChats = async (ids: string[], force: boolean) => {
    // The rows grey as the user says so, and come back if the delete does not
    // start: a plain chat is gone before a refetch could ever mark it.
    const asked = new Set(ids);
    // A chat can be deleted from the archive's fold as well as from the list.
    const mark = (value: boolean, which: ReadonlySet<string>) => {
      for (const id of which) {
        if (value) {
          pendingDeleting.current.add(id);
          answeredWork.current.delete(id);
        } else {
          pendingDeleting.current.delete(id);
          answeredWork.current.delete(id);
        }
      }
      const patch = { deleting: value };
      setSessions((prev) => markPending(prev, which, patch));
      setArchivedSessions((prev) => markPending(prev, which, patch));
    };
    mark(true, asked);

    const result = await requestChatDelete(ids, force).catch((err: unknown) => {
      mark(false, asked);
      throw err;
    });
    answerWork(asked);

    const going = new Set(result.queued);
    mark(false, new Set(result.failed.map((f) => f.sessionId)));

    const survivors = result.failed.map((failure) => failure.sessionId);
    // Whatever survived stays picked, and stays in the box, so the retry that
    // confirms the discard targets only the chats still there.
    setSelectedIds(new Set(survivors));
    setPendingDelete(survivors.length > 0 ? { kind: "chats", ids: survivors } : null);
    if (activeSessionId && going.has(activeSessionId)) {
      router.push(projectId ? `/dashboard/coder/${projectId}` : "/dashboard/chat");
    }
    if (result.failed.length === 0) return;

    const reason = result.failed[0]?.error ?? "Could not delete the chat";
    if (result.queued.length > 0) {
      toast.error(
        `Deleting ${result.queued.length} of ${ids.length} chats. the rest are still selected: ${reason}`,
      );
    }
    // The box shows the reason, and asks again when a confirmation overrides it.
    throw deleteFailure(result.failed);
  };

  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const startSelect = useCallback((id: string) => {
    setSelectedIds((prev) => new Set(prev).add(id));
  }, []);

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
  }, []);

  // The row moves the moment the pin is clicked. a failed request puts it back,
  // so the list never claims a pin the server did not keep.
  const togglePin = useCallback(async (id: string, pinned: boolean) => {
    const apply = (value: boolean) =>
      setSessions((prev) =>
        prev.map((session) => (session.id === id ? { ...session, pinned: value } : session)),
      );

    apply(pinned);
    try {
      await saveChatPin(id, pinned);
    } catch (err) {
      console.error(`Failed to ${pinned ? "pin" : "unpin"} chat ${id}:`, err);
      apply(!pinned);
      toast.error(pinned ? "Could not pin the chat" : "Could not unpin the chat");
    }
  }, []);

  // Pinned chats sit at the top, where a long list never buries them.
  const { pinned, unpinned } = useMemo(() => {
    const pinnedRows: ChatSession[] = [];
    const unpinnedRows: ChatSession[] = [];
    for (const session of sessions) (session.pinned ? pinnedRows : unpinnedRows).push(session);
    return { pinned: pinnedRows, unpinned: unpinnedRows };
  }, [sessions]);

  const setArchivedRows = useCallback(
    async (ids: readonly string[], value: boolean, force: boolean = false) => {
      const result = await requestChatArchive(ids, { archived: value, force });
      if (result.failed.length > 0) throw archiveFailure(result.failed);
    },
    [],
  );

  // A project chat cannot answer any more, so the conversation that was open
  // hands back the list its archive fold lives in.
  const leaveArchivedChat = useCallback(
    (id: string) => {
      if (activeSessionId !== id) return;
      router.push(projectId ? `/dashboard/coder/${projectId}` : "/dashboard/chat");
    },
    [activeSessionId, projectId, router],
  );

  // A row the server is archiving stays greyed until the archive lands, and a
  // new attempt clears the reason the last one stopped.
  const markArchiving = useCallback((value: boolean, which: ReadonlySet<string>) => {
    for (const id of which) {
      if (value) {
        pendingArchiving.current.add(id);
        answeredWork.current.delete(id);
        archiveFailures.current.delete(id);
      } else {
        pendingArchiving.current.delete(id);
        answeredWork.current.delete(id);
      }
    }
    const patch = value
      ? { archiving: true, archiveError: null, archiveErrorCode: null }
      : { archiving: false };
    setSessions((prev) => markPending(prev, which, patch));
    setArchivedSessions((prev) => markPending(prev, which, patch));
  }, []);

  // A chat the archiving stopped on wears why, so a failed archive is never a
  // row that quietly comes back.
  const recordArchiveFailures = useCallback((failures: ArchiveChatsResponse["failed"]) => {
    if (failures.length === 0) return;
    for (const failure of failures) {
      archiveFailures.current.set(failure.sessionId, {
        message: failure.error,
        ...(failure.code ? { code: failure.code } : {}),
      });
    }
    const byId = new Map(failures.map((failure) => [failure.sessionId, failure]));
    const patch = (rows: ChatSession[]) =>
      rows.map((row) => {
        const failure = byId.get(row.id);
        if (!failure) return row;
        return { ...row, archiveError: failure.error, archiveErrorCode: failure.code ?? null };
      });
    setSessions(patch);
    setArchivedSessions(patch);
  }, []);

  // One archive request: the rows grey until the server answers, and whatever
  // it refused loses its spinner and carries the reason.
  const requestArchived = useCallback(
    async (ids: string[], force: boolean): Promise<ArchiveChatsResponse> => {
      const asked = new Set(ids);
      markArchiving(true, asked);
      try {
        const result = await requestChatArchive(ids, { archived: true, force });
        answerWork(asked);
        const failedIds = result.failed.map((failure) => failure.sessionId);
        markArchiving(false, new Set(failedIds));
        recordArchiveFailures(result.failed);
        return result;
      } catch (err) {
        markArchiving(false, asked);
        const message = err instanceof Error ? err.message : "Could not archive the chat";
        recordArchiveFailures(ids.map((sessionId) => ({ sessionId, error: message })));
        throw err;
      }
    },
    [markArchiving, recordArchiveFailures],
  );

  // One archive for a row and for a selection: the server marks the chats and
  // tears their checkouts down in the background, so the rows grey at once and
  // stay greyed until the archive lands.
  const archiveChats = useCallback(
    async (chats: ChatSession[], force: boolean = false) => {
      if (chats.length === 0) return;
      const ids = chats.map((chat) => chat.id);

      let result: ArchiveChatsResponse;
      try {
        result = await requestArchived(ids, force);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Could not archive the chat");
        return;
      }

      const failedIds = result.failed.map((failure) => failure.sessionId);
      // Whatever failed is still selected for a retry.
      setSelectedIds(new Set(failedIds));

      const failedChats = chats.filter((chat) => failedIds.includes(chat.id));
      const accepted = chats.filter((chat) => result.archived.includes(chat.id));
      if (accepted.length > 0) {
        // A project chat cannot answer any more, so an open one hands back the list.
        for (const chat of accepted) if (!chat.canUnarchive) leaveArchivedChat(chat.id);
        const single = accepted.length === 1;
        const label = single ? "Chat" : `${accepted.length} chats`;
        if (accepted.every((chat) => chat.canUnarchive)) {
          toast(single ? "Chat archived" : `${label} archived`, {
            action: {
              label: "Undo",
              onClick: () => {
                setArchivedRows(result.archived, false).catch((err: unknown) => {
                  console.error(
                    `Failed to undo the archive of ${result.archived.join(", ")}:`,
                    err,
                  );
                  toast.error(
                    single ? "Could not unarchive the chat" : "Could not unarchive the chats",
                  );
                });
              },
            },
          });
        } else {
          toast(
            single
              ? "Chat archived. Its checkout is being removed, so it stays in the archive."
              : `${label} archived. Their checkouts are being removed, so they stay in the archive.`,
          );
        }
      }

      if (result.failed.length === 0) return;

      // A checkout holding work that exists nowhere else asks first, the same
      // way a delete does. A retry that already discarded it reports instead.
      const refusal = archiveFailure(result.failed);
      const forceable = isForcedRetryRefusal(refusal) && !force;
      if (accepted.length > 0) {
        toast.error(
          `Archiving ${accepted.length} of ${ids.length} chats. the rest are still selected: ${refusal.message}`,
        );
      } else if (!forceable) {
        toast.error(refusal.message);
      }
      if (!forceable) return;
      setPendingArchive({
        ids: failedIds,
        title: failedChats.length === 1 ? failedChats[0]!.title : `${failedIds.length} chats`,
        reason: refusal.message,
      });
    },
    [requestArchived, setArchivedRows, leaveArchivedChat],
  );

  const unarchiveChat = useCallback(
    async (session: ChatSession) => {
      try {
        await setArchivedRows([session.id], false);
        toast("Chat unarchived");
      } catch (err) {
        console.error(`Failed to unarchive chat ${session.id}:`, err);
        toast.error(err instanceof Error ? err.message : "Could not unarchive the chat");
      }
    },
    [setArchivedRows],
  );

  // Every child of one chat goes in a single request. The row's count drops as
  // they are queued, so a fold with nothing left under it goes with them.
  const deleteSubagents = async (sessionId: string) => {
    const result = await requestSubagentDelete(sessionId);
    const going = new Set(result.queued);
    if (activeSessionId && going.has(activeSessionId)) router.push(hrefFor(sessionId));
    if (going.size > 0) {
      setSessions((prev) =>
        prev.map((session) =>
          session.id === sessionId
            ? { ...session, subagentCount: Math.max(0, subagentCountOf(session) - going.size) }
            : session,
        ),
      );
    }
    if (result.failed.length > 0) throw deleteFailure(result.failed);
  };

  const setSubagentCount = useCallback((sessionId: string, count: number) => {
    setSessions((prev) => {
      const row = prev.find((candidate) => candidate.id === sessionId);
      if (!row || row.subagentCount === count) return prev;
      return prev.map((candidate) =>
        candidate.id === sessionId ? { ...candidate, subagentCount: count } : candidate,
      );
    });
  }, []);

  const askDelete = useCallback((ids: string[]) => setPendingDelete({ kind: "chats", ids }), []);

  const askDeleteSubagents = useCallback(
    (sessionId: string, count: number) => setPendingDelete({ kind: "subagents", sessionId, count }),
    [],
  );

  const selectedSessions = useMemo(
    () => sessions.filter((session) => selectedIds.has(session.id)),
    [sessions, selectedIds],
  );

  const confirmPendingChats = (force: boolean): Promise<void> =>
    pendingDelete?.kind === "chats" ? deleteChats(pendingDelete.ids, force) : Promise.resolve();

  const confirmPendingSubagents = (): Promise<void> =>
    pendingDelete?.kind === "subagents"
      ? deleteSubagents(pendingDelete.sessionId)
      : Promise.resolve();

  const confirmPendingArchive = async (force: boolean): Promise<void> => {
    const pending = pendingArchive;
    if (!pending) return;
    const result = await requestArchived(pending.ids, force);

    if (result.failed.length > 0) {
      setPendingArchive({ ...pending, ids: result.failed.map((failure) => failure.sessionId) });
      throw archiveFailure(result.failed);
    }

    setPendingArchive(null);
    setSelectedIds(new Set());
    for (const id of pending.ids) leaveArchivedChat(id);
    toast(
      pending.ids.length > 1
        ? `${pending.ids.length} chats archived. Their checkouts are being removed, so they stay in the archive.`
        : "Chat archived. Its checkout is being removed, so it stays in the archive.",
    );
  };

  return {
    activeSessionId,
    sessions,
    header: header?.id === projectId ? header : null,
    loading,
    pinned,
    unpinned,
    hrefFor,
    archivedCount,
    archivedSessions,
    archivedOpen,
    archivedLoading,
    openArchived: (open: boolean) => {
      setArchivedOpen(open);
      if (open && !archivedLoaded.current) void fetchArchived();
    },
    selecting,
    selectedIds,
    selectedSessions,
    toggleSelect,
    startSelect,
    clearSelection,
    togglePin: (id: string, pinnedValue: boolean) => void togglePin(id, pinnedValue),
    archiveChats: (chats: ChatSession[]) => void archiveChats(chats),
    unarchiveChat: (session: ChatSession) => void unarchiveChat(session),
    askDelete,
    askDeleteSubagents,
    setSubagentCount,
    pendingDelete,
    dismissDelete: () => setPendingDelete(null),
    confirmDeleteChats: confirmPendingChats,
    confirmDeleteSubagents: confirmPendingSubagents,
    pendingArchive,
    dismissArchive: () => setPendingArchive(null),
    confirmArchive: confirmPendingArchive,
    actionError,
    showError: (session: ChatSession) => {
      const error = sessionError(session);
      if (!error) return;
      setActionError({ ...error, id: session.id });
    },
    dismissError: () => setActionError(null),
    retryError: (force: boolean) => {
      const stuck = actionError;
      setActionError(null);
      if (!stuck) return;
      if (stuck.action === "archive") {
        const chat =
          sessions.find((session) => session.id === stuck.id) ??
          archivedSessions.find((session) => session.id === stuck.id);
        if (!chat) return;
        void archiveChats([chat], force);
        return;
      }
      deleteChats([stuck.id], force).catch((err: unknown) => {
        console.error(`Failed to retry the delete of chat ${stuck.id}:`, err);
      });
    },
  };
}

/** One chat's row, with the children it started folded under it. */
function ChatSessionRow({ list, session }: { list: ChatSessionList; session: ChatSession }) {
  const hasSubagents = useFeature("subagents");
  const inArchive = session.archived === true;
  const subagentCount = subagentCountOf(session);
  const date = session.lastActivityAt ?? session.updatedAt;
  // Rows from before sharing carry no flag, and the owner may manage them.
  const canManage = session.canManage !== false;

  return (
    <Fragment>
      <ChatListRow
        title={session.title}
        participants={session.participants ?? []}
        active={session.id === list.activeSessionId}
        pinned={session.pinned ?? false}
        // The spinner already says this chat is alive; the dot would be noise beside it.
        unread={Boolean(session.unread) && !session.isGenerating}
        busy={session.deleting ? "delete" : session.archiving ? "archive" : null}
        error={sessionError(session)}
        onShowError={() => list.showError(session)}
        accessories={
          <>
            {session.isGenerating && (
              <Spinner className="text-muted-foreground -ml-0.5 h-3 w-3" label="Generating" />
            )}
            {session.forkedFromSessionId && (
              <GitBranch className="text-muted-foreground h-3 w-3 shrink-0" />
            )}
            {session.temporary && <Ghost className="text-muted-foreground h-3 w-3 shrink-0" />}
            {session.origin === "watcher" && <WatcherChatBadge />}
            {(session.watcherCount ?? 0) > 0 && (
              // Watchers go when the chat goes, and are otherwise only visible
              // inside the conversation, so the list has to own up to them.
              <span
                role="img"
                title={watcherLabel(session.watcherCount ?? 0)}
                aria-label={watcherLabel(session.watcherCount ?? 0)}
                className="text-muted-foreground flex shrink-0 items-center"
              >
                <Radar className="h-3.5 w-3.5" />
              </span>
            )}
          </>
        }
        subtitle={
          <>
            {date ? <span className="shrink-0">{formatDate(date)}</span> : null}
            {/* A branch tells two chats of one project apart. */}
            {session.worktree && (
              <span className="min-w-0 truncate">{session.worktree.branch}</span>
            )}
            {session.forkedFromSessionId && <span className="shrink-0">fork</span>}
            {session.temporary && <span className="shrink-0">auto-delete</span>}
            {inArchive && <span className="shrink-0">archived</span>}
          </>
        }
        // An archived chat is not a list to pick from or pin in: it has one
        // row of its own and the way out of the archive. Pinning belongs to
        // the viewer's own list, so even a shared chat offers it.
        {...(inArchive
          ? {}
          : {
              onTogglePin: () => list.togglePin(session.id, !session.pinned),
              ...(canManage
                ? {
                    selection: {
                      selecting: list.selecting,
                      selected: list.selectedIds.has(session.id),
                      toggle: () => list.toggleSelect(session.id),
                      start: () => list.startSelect(session.id),
                    },
                    onArchive: () => list.archiveChats([session]),
                  }
                : {}),
            })}
        {...(inArchive && canManage && session.canUnarchive
          ? { onUnarchive: () => list.unarchiveChat(session) }
          : {})}
        href={list.hrefFor(session.id)}
        {...(canManage ? { onDelete: () => list.askDelete([session.id]) } : {})}
        subagents={
          !inArchive && canManage && hasSubagents && subagentCount > 0
            ? {
                count: subagentCount,
                onDelete: () => list.askDeleteSubagents(session.id, subagentCount),
              }
            : undefined
        }
      />
      {hasSubagents && subagentCount > 0 ? (
        <SubagentRows
          sessionId={session.id}
          count={subagentCount}
          activeSessionId={list.activeSessionId}
          parentHref={list.hrefFor(session.id)}
          onCountChange={(count) => list.setSubagentCount(session.id, count)}
          canManage={canManage}
        />
      ) : null}
    </Fragment>
  );
}

/** The archive behind the fold at the bottom of the list. */
function ChatArchivedFold({ list }: { list: ChatSessionList }) {
  if (list.archivedCount === 0) return null;

  return (
    <Collapsible
      open={list.archivedOpen}
      onOpenChange={list.openArchived}
      className="border-border/40 mt-1 border-t pt-1"
    >
      <CollapsibleTrigger
        aria-label={list.archivedOpen ? "Hide archived chats" : "Show archived chats"}
        className="group text-muted-foreground hover:bg-accent/60 hover:text-foreground flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs transition-colors duration-150"
      >
        <ChevronRight className="h-3.5 w-3.5 shrink-0 transition-transform duration-150 group-data-panel-open:rotate-90" />
        <span className="min-w-0 flex-1 truncate font-medium">Archived chats</span>
        <Badge variant="secondary" className="tabular-nums">
          {list.archivedCount}
        </Badge>
      </CollapsibleTrigger>
      <CollapsibleContent>
        {list.archivedLoading && list.archivedSessions.length === 0 ? (
          <div className="flex items-center justify-center py-3">
            <Spinner className="text-muted-foreground h-4 w-4" />
          </div>
        ) : (
          list.archivedSessions.map((session) => (
            <ChatSessionRow key={session.id} list={list} session={session} />
          ))
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * The list's rows: pinned chats on top, the rest under them, and the archive
 * behind its fold. `empty` is what a list with nothing to show says instead.
 */
export function ChatSessionRows({ list, empty }: { list: ChatSessionList; empty?: ReactNode }) {
  const renderRow = (session: ChatSession) => (
    <ChatSessionRow key={session.id} list={list} session={session} />
  );

  if (list.sessions.length === 0 && list.archivedCount === 0) return <>{empty ?? null}</>;

  return (
    <PinnedChatGroup
      pinned={list.pinned}
      renderRows={(items) => items.map(renderRow)}
      hasRest={list.unpinned.length > 0 || list.archivedCount > 0}
    >
      {list.unpinned.map(renderRow)}
      <ChatArchivedFold list={list} />
    </PinnedChatGroup>
  );
}

/**
 * The selection bar: counts what is picked and hands the list its two actions.
 *
 * Pinned below the list, not above it: a row that jumps out from under the
 * finger would hand the click that follows a hold to a neighbour, and select a
 * chat nobody touched. Out of reach of a sheet's own close button in the
 * panel's top corner, too.
 */
export function ChatSelectionBar({ list }: { list: ChatSessionList }) {
  if (!list.selecting) return null;
  const count = list.selectedIds.size;
  const archiving = list.selectedSessions.some((session) => session.archiving);

  return (
    <div className="border-border/30 flex h-11 shrink-0 items-center gap-1 border-t px-2 md:px-4">
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Cancel selection"
        onClick={list.clearSelection}
      >
        <X />
      </Button>
      <span className="min-w-0 flex-1 truncate px-1 text-sm font-medium">{count} selected</span>
      <Button
        variant="ghost"
        size="sm"
        className="h-8 shrink-0"
        aria-label={`Archive ${count} selected ${count === 1 ? "chat" : "chats"}`}
        disabled={archiving}
        onClick={() => list.archiveChats(list.selectedSessions)}
      >
        {archiving ? <Spinner label="Archiving" /> : <Archive />}
        Archive
      </Button>
      <Button
        variant="destructive"
        size="icon-sm"
        className="shrink-0"
        aria-label={`Delete ${count} selected ${count === 1 ? "chat" : "chats"}`}
        onClick={() => list.askDelete([...list.selectedIds])}
      >
        <Trash2 />
      </Button>
    </div>
  );
}

/** The boxes a chat list opens: delete, archive's retry, and the reason a delete stopped. */
export function ChatSessionDialogs({ list }: { list: ChatSessionList }) {
  const pendingChats = list.pendingDelete?.kind === "chats" ? list.pendingDelete.ids : null;
  const pendingSubagents = list.pendingDelete?.kind === "subagents" ? list.pendingDelete : null;
  const pendingCount = pendingChats?.length ?? pendingSubagents?.count ?? 0;
  const pendingWatcherCount = (pendingChats ?? []).reduce(
    (count, id) => count + (list.sessions.find((s) => s.id === id)?.watcherCount ?? 0),
    0,
  );

  return (
    <>
      {/* One confirmation for both delete paths. Watchers ride along with the
          chat (the DB cascade removes them), so the box says so when any are
          attached. otherwise the user loses scheduled jobs without a trace. */}
      <ForceDeleteDialog
        open={pendingChats !== null}
        onOpenChange={(open) => !open && list.dismissDelete()}
        title={`Delete ${pendingCount} ${pendingCount === 1 ? "chat" : "chats"}?`}
        description={
          <>
            This removes {pendingCount === 1 ? "the chat" : "the chats"}, along with{" "}
            {pendingCount === 1 ? "its" : "their"} messages and attachments.
            {pendingWatcherCount > 0 && (
              <>
                {" "}
                This also deletes {pendingWatcherCount}{" "}
                {pendingWatcherCount === 1 ? "watcher" : "watchers"}. their scheduled checks stop
                immediately.
              </>
            )}{" "}
            This cannot be undone.
          </>
        }
        discard={
          pendingCount === 1
            ? "this chat's uncommitted changes"
            : "these chats' uncommitted changes"
        }
        onDelete={(force) => list.confirmDeleteChats(force)}
      />

      {/* Archiving a project chat removes its checkout, so a chat holding work
          nobody else has asks here before the work goes. */}
      <ForceDeleteDialog
        open={list.pendingArchive !== null}
        onOpenChange={(open) => !open && list.dismissArchive()}
        actionLabel="Archive"
        actionIcon={<Archive />}
        startsForced
        title={`Archive ${list.pendingArchive?.title ?? "this chat"}?`}
        description={list.pendingArchive?.reason}
        discard={
          list.pendingArchive && list.pendingArchive.ids.length > 1
            ? "their uncommitted changes"
            : "this chat's uncommitted changes"
        }
        onDelete={(force) => list.confirmArchive(force)}
      />

      {/* The other delete a row can start: every child of one chat. */}
      <SubagentDeleteDialog
        count={pendingSubagents?.count ?? 0}
        open={pendingSubagents !== null}
        onOpenChange={(open) => !open && list.dismissDelete()}
        onDelete={() => list.confirmDeleteSubagents()}
      />

      {/* Why a chat is still here. The retry is the same delete with the answer
          the refusal asked for; the row says how it went. */}
      <ChatErrorDialog
        error={list.actionError}
        onClose={list.dismissError}
        onRetry={list.retryError}
      />
    </>
  );
}
