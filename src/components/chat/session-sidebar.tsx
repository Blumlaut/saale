"use client";

import { Fragment, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { GlassPanel } from "@/components/ui/glass-panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Spinner } from "@/components/ui/spinner";
import { PinnedChatGroup, ChatListRow, WatcherChatBadge } from "@/components/chat/chat-list";
import { SubagentRows } from "@/components/chat/subagent-rows";
import { SubagentDeleteDialog } from "@/components/chat/subagent-delete-dialog";
import { useOnResume } from "@/hooks/use-on-resume";
import { useDeletingPoll } from "@/hooks/use-deleting-poll";
import { useChatsChanged } from "@/hooks/use-chats-changed";
import { useFeature } from "@/components/providers/features-provider";
import { fetchJson } from "@/lib/http";
import { saveChatPin } from "@/lib/chat/pin";
import { DeleteErrorDialog, type ChatDeleteError } from "@/components/chat/delete-error-dialog";
import { deleteFailure, requestChatDelete, requestSubagentDelete } from "@/lib/chat/delete-chat";
import { archiveFailure, requestChatArchive } from "@/lib/chat/archive-chat";
import { ForceDeleteDialog } from "@/components/shared/force-delete-dialog";
import { isForcedRetryRefusal } from "@/lib/coder/force-delete";
import {
  Archive,
  Trash2,
  Loader2,
  Ghost,
  GitBranch,
  ChevronLeft,
  ChevronRight,
  MessageSquarePlus,
  Radar,
  X,
} from "lucide-react";

interface ChatSession {
  id: string;
  title: string;
  temporary: boolean;
  pinned: boolean;
  messageCount: number;
  watcherCount: number;
  updatedAt: string;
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
}

/** The project a coder chat list belongs to, as its header names it. */
interface CoderProjectHeader {
  id: string;
  name: string;
  slug: string;
  defaultBranch: string;
}

/** A delete waiting for the user's answer. */
type PendingDelete =
  { kind: "chats"; ids: string[] } | { kind: "subagents"; sessionId: string; count: number };

/** An archive stopped by a checkout holding work nobody else has. */
interface PendingArchive {
  ids: string[];
  title: string;
  reason: string;
}

/** How many children a chat started, which is what its fold and menu count. */
function subagentCountOf(session: ChatSession): number {
  return session.subagentCount ?? 0;
}

/** The same list with these rows marked (or unmarked) as on their way out. */
function markPending(
  sessions: ChatSession[],
  ids: ReadonlySet<string>,
  patch: Pick<ChatSession, "deleting" | "archiving">,
): ChatSession[] {
  return sessions.map((session) => (ids.has(session.id) ? { ...session, ...patch } : session));
}

/** The title bar's new-chat action. Phones get the full-width bar below instead. */
function NewChatIconButton({ onNewChat }: { onNewChat: () => void }) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      className="hidden shrink-0 md:inline-flex"
      aria-label="New chat"
      onClick={onNewChat}
    >
      <MessageSquarePlus className="h-4 w-4" />
    </Button>
  );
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

/** The projects index: the step above a project's own page. */
const PROJECTS_INDEX = { href: "/dashboard/coder", label: "All projects" };

/** The project page a chat belongs to: the step above a project's chat. */
export function projectUp(projectId: string): { href: string; label: string } {
  return { href: `/dashboard/coder/${projectId}`, label: "Back to the project" };
}

/**
 * One user's chat list, in the chat view and in a coder project.
 *
 * The two lists read the same endpoint (a project's chats are the same rows,
 * with a `projectId`), so a row opens, pins, picks and deletes the same way in
 * both. A project list adds the project's name and each chat's branch, which is
 * what tells two chats of one project apart.
 */
export function SessionSidebar({
  activeSessionId,
  onNewChat,
  projectId,
  headerAction,
  up = PROJECTS_INDEX,
}: {
  activeSessionId?: string;
  onNewChat?: () => void;
  /** Set for a coder project's chats. */
  projectId?: string;
  /** A control beside the list's name. the chat view puts the temporary toggle there. */
  headerAction?: ReactNode;
  /**
   * The step above this list.
   *
   * The project's own page shows the index above it; a chat shows the project
   * page, which is where its files and its other chats are.
   */
  up?: { href: string; label: string };
}) {
  const router = useRouter();
  const hasSubagents = useFeature("subagents");
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [project, setProject] = useState<CoderProjectHeader | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());
  // The archive behind the fold at the bottom of the list. It is read when the
  // fold is first opened: a list of every chat ever archived is not worth
  // carrying to show a row nobody asked for.
  const [archivedSessions, setArchivedSessions] = useState<ChatSession[]>([]);
  const [archivedCount, setArchivedCount] = useState(0);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [archivedLoading, setArchivedLoading] = useState(false);
  const archivedLoaded = useRef(false);
  // The delete waiting for an answer: chats, one from the row menu or several
  // from the selection bar, or every child of one chat.
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  // An archive a checkout refused, which the box asks about again.
  const [pendingArchive, setPendingArchive] = useState<PendingArchive | null>(null);
  // The chat a red mark was clicked on, and what stopped its delete.
  const [deleteError, setDeleteError] = useState<(ChatDeleteError & { id: string }) | null>(null);

  const listUrl = projectId
    ? `/api/chat/sessions?projectId=${encodeURIComponent(projectId)}`
    : "/api/chat/sessions";
  const archivedUrl = `${listUrl}${listUrl.includes("?") ? "&" : "?"}archived=1`;

  // No separate mode flag: a selection exists exactly as long as chats are
  // picked, so dropping the last one leaves the list back in its normal state.
  const selecting = selectedIds.size > 0;

  const fetchSessions = useCallback(async () => {
    try {
      const data = await fetchJson<{
        sessions: ChatSession[];
        project?: CoderProjectHeader | null;
        archivedCount?: number;
      }>(listUrl);
      setSessions(data.sessions);
      setProject(data.project ?? null);
      setArchivedCount(data.archivedCount ?? 0);
    } catch (err) {
      console.error("Failed to load chat sessions:", err);
    } finally {
      setLoading(false);
    }
  }, [listUrl]);

  const fetchArchived = useCallback(async () => {
    setArchivedLoading(true);
    try {
      const data = await fetchJson<{ sessions: ChatSession[] }>(archivedUrl);
      setArchivedSessions(data.sessions);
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

  // A rename, a pin, an archive, a delete, a watcher, a chat that started a
  // child: every write to a chat row ends in one broadcast, and this list reads
  // again. The poll behind the subscription is what carries the ones no client
  // can see.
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

  // A chat on its way out leaves the list when the server has removed it, not
  // when the request lands, so the row is asked about until it is gone. That
  // row can be in the archive as well as in the list.
  useDeletingPoll(
    sessions.some((session) => session.deleting) ||
      archivedSessions.some((session) => session.deleting),
    refreshLists,
  );

  // One delete for one or many: the endpoint takes a list, and a failed single
  // delete reports like a failed batch.
  const deleteChats = async (ids: string[], force: boolean) => {
    // The rows grey as the user says so, and come back if the delete does not
    // start: a plain chat is gone before a refetch could ever mark it.
    const asked = new Set(ids);
    // A chat can be deleted from the archive's fold as well as from the list.
    const mark = (value: boolean, which: ReadonlySet<string>) => {
      const patch = { deleting: value };
      setSessions((prev) => markPending(prev, which, patch));
      setArchivedSessions((prev) => markPending(prev, which, patch));
    };
    mark(true, asked);

    const result = await requestChatDelete(ids, force).catch((err: unknown) => {
      mark(false, asked);
      throw err;
    });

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

  const requestDelete = (ids: string[]) => setPendingDelete({ kind: "chats", ids });

  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const selectRow = useCallback((id: string) => {
    setSelectedIds((prev) => new Set(prev).add(id));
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
  const { pinned: pinnedSessions, unpinned } = useMemo(() => {
    const pinned: ChatSession[] = [];
    const unpinned: ChatSession[] = [];
    for (const session of sessions) (session.pinned ? pinned : unpinned).push(session);
    return { pinned, unpinned };
  }, [sessions]);

  const setArchived = useCallback(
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

  // One archive for a row and for a selection: only the notice counts them.
  const archiveChats = useCallback(
    async (chats: ChatSession[]) => {
      if (chats.length === 0) return;
      const ids = chats.map((chat) => chat.id);
      const single = chats.length === 1;
      const label = single ? "Chat" : `${chats.length} chats`;
      const back = () => setSelectedIds(new Set());

      const notice = () =>
        chats.every((chat) => chat.canUnarchive)
          ? toast(single ? "Chat archived" : `${label} archived`, {
              action: {
                label: "Undo",
                onClick: () => {
                  setArchived(ids, false).catch((err: unknown) => {
                    console.error(`Failed to undo the archive of ${ids.join(", ")}:`, err);
                    toast.error(
                      single ? "Could not unarchive the chat" : "Could not unarchive the chats",
                    );
                  });
                },
              },
            })
          : toast(
              single
                ? "Chat archived. Its checkout was removed, so it stays in the archive."
                : `${label} archived. Their checkouts were removed, so they stay in the archive.`,
            );

      // A checkout is removed before the answer comes, and that wait is long
      // enough to need saying: the rows grey until it lands.
      const archiving = new Set(ids);
      const mark = (value: boolean) => {
        const patch = { archiving: value };
        setSessions((prev) => markPending(prev, archiving, patch));
        setArchivedSessions((prev) => markPending(prev, archiving, patch));
      };
      mark(true);

      try {
        await setArchived(ids, true);
        // A project chat cannot answer any more, so an open one hands back the list.
        for (const chat of chats) if (!chat.canUnarchive) leaveArchivedChat(chat.id);
        back();
        mark(false);
        notice();
      } catch (err) {
        mark(false);
        // A checkout holding work that exists nowhere else asks first, the same
        // way a delete does.
        if (!isForcedRetryRefusal(err)) {
          toast.error(err instanceof Error ? err.message : "Could not archive the chat");
          return;
        }
        setPendingArchive({
          ids,
          title: single ? chats[0]!.title : label,
          reason: err instanceof Error ? err.message : "The checkout was kept",
        });
      }
    },
    [setArchived, leaveArchivedChat],
  );

  const unarchiveChatRow = useCallback(
    async (session: ChatSession) => {
      try {
        await setArchived([session.id], false);
        toast("Chat unarchived");
      } catch (err) {
        console.error(`Failed to unarchive chat ${session.id}:`, err);
        toast.error(err instanceof Error ? err.message : "Could not unarchive the chat");
      }
    },
    [setArchived],
  );

  const sessionHref = useCallback(
    (id: string) => (projectId ? `/dashboard/coder/${projectId}/${id}` : `/dashboard/chat/${id}`),
    [projectId],
  );

  // Every child of one chat goes in a single request. The row's count drops as
  // they are queued, so a fold with nothing left under it goes with them.
  const deleteSubagents = async (sessionId: string) => {
    const result = await requestSubagentDelete(sessionId);
    const going = new Set(result.queued);
    if (activeSessionId && going.has(activeSessionId)) router.push(sessionHref(sessionId));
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

  const renderRow = (session: ChatSession) => {
    const inArchive = session.archived === true;

    return (
      <Fragment key={session.id}>
        <ChatListRow
          title={session.title}
          active={session.id === activeSessionId}
          pinned={session.pinned}
          // The spinner already says this chat is alive; the dot would be noise beside it.
          unread={Boolean(session.unread) && !session.isGenerating}
          busy={session.deleting ? "delete" : session.archiving ? "archive" : null}
          deleteError={
            session.deleteError
              ? {
                  title: session.title,
                  message: session.deleteError,
                  code: session.deleteErrorCode,
                }
              : null
          }
          onShowDeleteError={() =>
            session.deleteError &&
            setDeleteError({
              id: session.id,
              title: session.title,
              message: session.deleteError,
              code: session.deleteErrorCode,
            })
          }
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
              {session.watcherCount > 0 && (
                // Watchers go when the chat goes, and are otherwise only visible
                // inside the conversation, so the list has to own up to them.
                <span
                  role="img"
                  title={watcherLabel(session.watcherCount)}
                  aria-label={watcherLabel(session.watcherCount)}
                  className="text-muted-foreground flex shrink-0 items-center"
                >
                  <Radar className="h-3.5 w-3.5" />
                </span>
              )}
            </>
          }
          subtitle={
            <>
              <span className="shrink-0">
                {formatDate(session.lastActivityAt ?? session.updatedAt)}
              </span>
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
          // row of its own and the way out of the archive.
          {...(inArchive
            ? {}
            : {
                selection: {
                  selecting,
                  selected: selectedIds.has(session.id),
                  toggle: () => toggleSelect(session.id),
                  start: () => selectRow(session.id),
                },
                onTogglePin: () => togglePin(session.id, !session.pinned),
                onArchive: () => void archiveChats([session]),
              })}
          {...(inArchive && session.canUnarchive
            ? { onUnarchive: () => void unarchiveChatRow(session) }
            : {})}
          href={sessionHref(session.id)}
          onDelete={() => requestDelete([session.id])}
          subagents={
            !inArchive && hasSubagents && subagentCountOf(session) > 0
              ? {
                  count: subagentCountOf(session),
                  onDelete: () =>
                    setPendingDelete({
                      kind: "subagents",
                      sessionId: session.id,
                      count: subagentCountOf(session),
                    }),
                }
              : undefined
          }
        />
        {hasSubagents && subagentCountOf(session) > 0 ? (
          <SubagentRows
            sessionId={session.id}
            count={subagentCountOf(session)}
            activeSessionId={activeSessionId}
            parentHref={sessionHref(session.id)}
            onCountChange={(count) =>
              setSessions((prev) => {
                const row = prev.find((candidate) => candidate.id === session.id);
                if (!row || row.subagentCount === count) return prev;
                return prev.map((candidate) =>
                  candidate.id === session.id ? { ...candidate, subagentCount: count } : candidate,
                );
              })
            }
          />
        ) : null}
      </Fragment>
    );
  };

  const selectedCount = selectedIds.size;
  const selectedSessions = useMemo(
    () => sessions.filter((session) => selectedIds.has(session.id)),
    [sessions, selectedIds],
  );

  const pendingChats = pendingDelete?.kind === "chats" ? pendingDelete.ids : null;
  const pendingSubagents = pendingDelete?.kind === "subagents" ? pendingDelete : null;
  const pendingCount = pendingChats?.length ?? pendingSubagents?.count ?? 0;
  const pendingWatcherCount = (pendingChats ?? []).reduce(
    (count, id) => count + (sessions.find((s) => s.id === id)?.watcherCount ?? 0),
    0,
  );
  // A project change keeps the last header until the new list answers.
  const header = project?.id === projectId ? project : null;

  return (
    <GlassPanel className="flex h-full w-full flex-col overflow-hidden rounded-none border-0 md:rounded-2xl">
      {/* Header. a project's chat list names the project and leads back to the
          rest of them. */}
      {projectId ? (
        <div className="border-border/30 flex shrink-0 items-center gap-1 border-b px-2 py-2">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={up.label}
            onClick={() => router.push(up.href)}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{header?.name ?? "Project"}</p>
            <p className="text-muted-foreground truncate text-xs">
              {header ? `${header.slug} · ${header.defaultBranch}` : ""}
            </p>
          </div>
          {headerAction}
          {onNewChat && <NewChatIconButton onNewChat={onNewChat} />}
        </div>
      ) : (
        <div className="border-border/30 flex h-11 shrink-0 items-center gap-2 border-b px-4">
          <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">Conversations</h2>
          {headerAction}
          {onNewChat && <NewChatIconButton onNewChat={onNewChat} />}
        </div>
      )}

      {/* New chat. the title bar owns it from md up, this bar is the phone's. */}
      {onNewChat && (
        <div className="border-border/30 border-b p-2 md:hidden">
          <Button className="h-9 w-full justify-center gap-2 rounded-lg" onClick={onNewChat}>
            <MessageSquarePlus className="h-4 w-4" />
            New chat
          </Button>
        </div>
      )}

      {/* Session list. An account whose chats are all archived still gets the
          fold below, or the archive would be a place with no way back to it. */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {loading ? (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="text-muted-foreground h-5 w-5 animate-spin" />
          </div>
        ) : sessions.length === 0 && archivedCount === 0 ? (
          <div className="flex flex-col items-center justify-center py-8 text-center">
            <p className="text-muted-foreground text-sm">No conversations yet</p>
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto px-2 py-1">
            <PinnedChatGroup
              pinned={pinnedSessions}
              renderRows={(items) => items.map(renderRow)}
              hasRest={unpinned.length > 0 || archivedCount > 0}
            >
              {unpinned.map(renderRow)}

              {archivedCount > 0 && (
                <Collapsible
                  open={archivedOpen}
                  onOpenChange={(open) => {
                    setArchivedOpen(open);
                    if (open && !archivedLoaded.current) void fetchArchived();
                  }}
                  className="border-border/40 mt-1 border-t pt-1"
                >
                  <CollapsibleTrigger
                    aria-label={archivedOpen ? "Hide archived chats" : "Show archived chats"}
                    className="group text-muted-foreground hover:bg-accent/60 hover:text-foreground flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs transition-colors duration-150"
                  >
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 transition-transform duration-150 group-data-panel-open:rotate-90" />
                    <span className="min-w-0 flex-1 truncate font-medium">Archived chats</span>
                    <Badge variant="secondary" className="tabular-nums">
                      {archivedCount}
                    </Badge>
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    {archivedLoading && archivedSessions.length === 0 ? (
                      <div className="flex items-center justify-center py-3">
                        <Loader2 className="text-muted-foreground h-4 w-4 animate-spin" />
                      </div>
                    ) : (
                      archivedSessions.map(renderRow)
                    )}
                  </CollapsibleContent>
                </Collapsible>
              )}
            </PinnedChatGroup>
          </div>
        )}
      </div>

      {/* Selection bar. pinned below the list, not above it: a row that jumps
          out from under the finger would hand the click that follows a hold to
          a neighbour, and select a chat nobody touched. Out of reach of the
          sheet's own close button in the panel's top corner, too. */}
      {selecting && (
        <div className="border-border/30 flex h-11 shrink-0 items-center gap-1 border-t px-2 md:px-4">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Cancel selection"
            onClick={() => setSelectedIds(new Set())}
          >
            <X />
          </Button>
          <span className="min-w-0 flex-1 truncate px-1 text-sm font-medium">
            {selectedCount} selected
          </span>
          <Button
            variant="ghost"
            size="sm"
            className="h-8 shrink-0"
            aria-label={`Archive ${selectedCount} selected ${selectedCount === 1 ? "chat" : "chats"}`}
            onClick={() => void archiveChats(selectedSessions)}
          >
            <Archive />
            Archive
          </Button>
          <Button
            variant="destructive"
            size="icon-sm"
            className="shrink-0"
            aria-label={`Delete ${selectedCount} selected ${selectedCount === 1 ? "chat" : "chats"}`}
            onClick={() => requestDelete([...selectedIds])}
          >
            <Trash2 />
          </Button>
        </div>
      )}

      {/* One confirmation for both delete paths. Watchers ride along with the
          chat (the DB cascade removes them), so the box says so when any are
          attached. otherwise the user loses scheduled jobs without a trace. */}
      <ForceDeleteDialog
        open={pendingChats !== null}
        onOpenChange={(open) => !open && setPendingDelete(null)}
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
        onDelete={(force) => (pendingChats ? deleteChats(pendingChats, force) : Promise.resolve())}
      />

      {/* Archiving a project chat removes its checkout, so a chat holding work
          nobody else has asks here before the work goes. */}
      <ForceDeleteDialog
        open={pendingArchive !== null}
        onOpenChange={(open) => !open && setPendingArchive(null)}
        actionLabel="Archive"
        actionIcon={<Archive />}
        startsForced
        title={`Archive ${pendingArchive?.title ?? "this chat"}?`}
        description={pendingArchive?.reason}
        discard={
          pendingArchive && pendingArchive.ids.length > 1
            ? "their uncommitted changes"
            : "this chat's uncommitted changes"
        }
        onDelete={async (force) => {
          const pending = pendingArchive;
          if (!pending) return;
          await setArchived(pending.ids, true, force);
          setPendingArchive(null);
          setSelectedIds(new Set());
          for (const id of pending.ids) leaveArchivedChat(id);
          toast(
            pending.ids.length > 1
              ? `${pending.ids.length} chats archived. Their checkouts were removed, so they stay in the archive.`
              : "Chat archived. Its checkout was removed, so it stays in the archive.",
          );
        }}
      />

      {/* The other delete a row can start: every child of one chat. */}
      <SubagentDeleteDialog
        count={pendingSubagents?.count ?? 0}
        open={pendingSubagents !== null}
        onOpenChange={(open) => !open && setPendingDelete(null)}
        onDelete={() =>
          pendingSubagents ? deleteSubagents(pendingSubagents.sessionId) : Promise.resolve()
        }
      />

      {/* Why a chat is still here. The retry is the same delete with the answer
          the refusal asked for; the row says how it went. */}
      <DeleteErrorDialog
        error={deleteError}
        onClose={() => setDeleteError(null)}
        onRetry={(force) => {
          const id = deleteError?.id;
          setDeleteError(null);
          if (!id) return;
          deleteChats([id], force).catch((err: unknown) => {
            console.error(`Failed to retry the delete of chat ${id}:`, err);
          });
        }}
      />
    </GlassPanel>
  );
}
