"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Bot, ChevronRight } from "lucide-react";
import { Spinner } from "@/components/ui/spinner";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ChatRowMenu } from "@/components/chat/chat-list";
import { SubagentDeleteDialog } from "@/components/chat/subagent-delete-dialog";
import { cn } from "@/lib/utils";
import { fetchJson } from "@/lib/http";
import { deleteFailure, requestChatDelete } from "@/lib/chat/delete-chat";
import { useFeature } from "@/components/providers/features-provider";
import { formatRelativeDate } from "@/lib/format";
import type { SubagentSummary } from "@/lib/chat/subagents";

/** How often an open list re-reads what its children are doing. */
const SUBAGENTS_POLL_MS = 5_000;

/** The status a row draws: a spinner, a ring for a waiting approval, or a dot. */
function StatusMark({ status }: { status: SubagentSummary["status"] }) {
  if (status === "running") {
    return <Spinner className="text-muted-foreground h-3 w-3 shrink-0" label="Running" />;
  }
  if (status === "waiting") {
    return (
      <span
        role="img"
        title="Waiting for your approval"
        aria-label="Waiting for your approval"
        className="border-primary size-2 shrink-0 rounded-full border-2"
      />
    );
  }
  return <span aria-hidden className="bg-muted-foreground/40 size-1.5 shrink-0 rounded-full" />;
}

/** What a child is doing, in the few words a row has room for. */
function statusText(subagent: SubagentSummary): string {
  // Short enough to sit beside the name in a row this narrow; the mark explains it.
  if (subagent.status === "waiting") return "needs you";
  if (subagent.status === "running") return subagent.activeToolName ?? "working";
  return formatRelativeDate(subagent.lastActivityAt);
}

/**
 * Deleting children: the row goes at once, the server queues the removal,
 * and a failure to start it comes back as a thrown reason. Shared by the
 * sidebar fold and the Agents panel.
 */
export function useSubagentDelete(options: {
  setSubagents: React.Dispatch<React.SetStateAction<SubagentSummary[] | null>>;
  /** After a removal lands, for a fold count or a view that was open. */
  onDeleted?: (removed: ReadonlySet<string>) => void;
}) {
  const [pendingDelete, setPendingDelete] = useState<string[] | null>(null);
  const [deleting, setDeleting] = useState<ReadonlySet<string>>(new Set());
  // Callbacks are new arrows each render; held in a ref so the remover keeps
  // its identity, the same way the fold's count callback is.
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  }, [options]);

  const removeChildren = useCallback(async (ids: string[]) => {
    setDeleting((prev) => new Set([...prev, ...ids]));
    try {
      const result = await requestChatDelete(ids, false);
      const going = new Set(result.queued);
      latest.current.setSubagents((prev) =>
        prev ? prev.filter((child) => !going.has(child.id)) : prev,
      );
      latest.current.onDeleted?.(going);
      if (result.failed.length > 0) throw deleteFailure(result.failed);
    } finally {
      setDeleting((prev) => {
        const next = new Set(prev);
        for (const id of ids) next.delete(id);
        return next;
      });
    }
  }, []);

  const dialog = (
    <SubagentDeleteDialog
      count={pendingDelete?.length ?? 0}
      open={pendingDelete !== null}
      onOpenChange={(next) => !next && setPendingDelete(null)}
      onDelete={() => (pendingDelete ? removeChildren(pendingDelete) : Promise.resolve())}
    />
  );

  return { pendingDelete, setPendingDelete, deleting, removeChildren, dialog };
}

/**
 * One row per child chat.
 *
 * The list is read when it is opened and again while it is open, so a sidebar
 * that never shows a child costs nothing. A child can be removed from its own
 * row, and the whole list from the row of the chat that started them.
 */
export function SubagentRows({
  sessionId,
  count = 0,
  activeSessionId,
  variant = "sidebar",
  defaultOpen = false,
  enabled = true,
  parentHref,
  onCountChange,
  canManage = true,
}: {
  /** The chat that started them. */
  sessionId: string;
  /** How many there are, for the collapsed row. The panel's copy has no fold. */
  count?: number;
  /** The child on screen, marked like any other open chat. */
  activeSessionId?: string | undefined;
  /** `sidebar` under a chat row, `panel` inside the side panel. */
  variant?: "sidebar" | "panel";
  defaultOpen?: boolean;
  /** False keeps the list off the wire, for a tab that is not on screen. */
  enabled?: boolean;
  /** Where to go when the child on screen is one of the ones deleted. */
  parentHref?: string | undefined;
  /** How many are left, so a fold with nothing under it can go. */
  onCountChange?: ((count: number) => void) | undefined;
  /** Whether the viewer may delete the children. */
  canManage?: boolean;
}) {
  const router = useRouter();
  const hasSubagents = useFeature("subagents");
  const [open, setOpen] = useState(defaultOpen);
  const [subagents, setSubagents] = useState<SubagentSummary[] | null>(null);
  const [loading, setLoading] = useState(false);
  const { deleting, setPendingDelete, dialog } = useSubagentDelete({
    setSubagents,
    onDeleted: (going) => {
      reportCount.current?.((subagentsRef.current?.length ?? 0) - going.size);
      if (parentHref && activeSessionId && going.has(activeSessionId)) router.push(parentHref);
    },
  });
  // The panel's copy has no fold: its tab is the fold, so it reads right away.
  const visible = hasSubagents && enabled && (open || variant === "panel");

  // The count belongs to the row above, whose callback is a new arrow each
  // render. Held in a ref so the polling effect below keeps its identity.
  const reportCount = useRef(onCountChange);
  useEffect(() => {
    reportCount.current = onCountChange;
  }, [onCountChange]);
  const subagentsRef = useRef(subagents);
  useEffect(() => {
    subagentsRef.current = subagents;
  }, [subagents]);

  const reload = useCallback(async () => {
    try {
      const data = await fetchJson<{ subagents: SubagentSummary[] }>(
        `/api/chat/sessions/${sessionId}/subagents`,
      );
      setSubagents(data.subagents);
      reportCount.current?.(data.subagents.length);
    } catch (err) {
      console.error(`Failed to load the subagents of ${sessionId}:`, err);
    } finally {
      setLoading(false);
    }
  }, [sessionId]);

  useEffect(() => {
    if (!visible) return;
    setLoading(true);
    void reload();
    const interval = setInterval(() => {
      if (document.visibilityState === "visible") void reload();
    }, SUBAGENTS_POLL_MS);
    return () => clearInterval(interval);
  }, [visible, reload]);

  // What the list actually holds once it has been read, the server's count before.
  const total = subagents?.length ?? count;

  // An account without the feature is offered neither the list nor its count.
  if (!hasSubagents) return null;

  if (variant === "panel") {
    return (
      <>
        <SubagentPanelList
          subagents={subagents}
          loading={loading}
          deleting={deleting}
          onDelete={(ids) => setPendingDelete(ids)}
          canManage={canManage}
        />
        {dialog}
      </>
    );
  }

  return (
    <div className="flex flex-col">
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger
          aria-label={`${open ? "Hide" : "Show"} ${total} ${total === 1 ? "subagent" : "subagents"}`}
          className="group text-muted-foreground hover:bg-accent/60 hover:text-foreground flex w-full items-center gap-1.5 rounded-lg py-1 pr-2 pl-7 text-left text-xs transition-colors duration-150"
        >
          <ChevronRight
            className={cn(
              "h-3 w-3 shrink-0 transition-transform duration-150",
              open && "rotate-90",
            )}
          />
          <Bot className="h-3 w-3 shrink-0" />
          <span className="min-w-0 flex-1 truncate">
            {total} {total === 1 ? "subagent" : "subagents"}
          </span>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="flex flex-col">
            {subagents === null ? (
              <div className="flex items-center gap-2 py-1.5 pl-7">
                <Spinner className="text-muted-foreground h-3 w-3" />
                <span className="text-muted-foreground text-xs">Loading…</span>
              </div>
            ) : (
              subagents.map((subagent) => (
                <SubagentRow
                  key={subagent.id}
                  subagent={subagent}
                  active={subagent.id === activeSessionId}
                  deleting={deleting.has(subagent.id)}
                  onDelete={() => setPendingDelete([subagent.id])}
                  canManage={canManage}
                />
              ))
            )}
          </div>
        </CollapsibleContent>
      </Collapsible>

      {dialog}
    </div>
  );
}

/** The panel's copy: no fold, because the tab is the fold. */
function SubagentPanelList({
  subagents,
  loading,
  deleting,
  onDelete,
  canManage,
}: {
  subagents: SubagentSummary[] | null;
  loading: boolean;
  deleting: ReadonlySet<string>;
  onDelete: (ids: string[]) => void;
  canManage: boolean;
}) {
  if (subagents === null) {
    return (
      <div className="flex items-center gap-2 px-3 py-3">
        {loading && <Spinner className="text-muted-foreground h-3.5 w-3.5" />}
        <span className="text-muted-foreground text-xs">Loading subagents</span>
      </div>
    );
  }

  if (subagents.length === 0) {
    return (
      <div className="flex flex-col items-center gap-1.5 px-4 py-10 text-center">
        <Bot className="text-muted-foreground/50 h-5 w-5" />
        <p className="text-xs font-medium">No subagents</p>
        <p className="text-muted-foreground text-xs">
          Ask for a second opinion and the child chat shows up here while it works.
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-0.5 p-2">
      {subagents.map((subagent) => (
        <SubagentRow
          key={subagent.id}
          subagent={subagent}
          variant="panel"
          deleting={deleting.has(subagent.id)}
          onDelete={() => onDelete([subagent.id])}
          canManage={canManage}
        />
      ))}
    </div>
  );
}

/**
 * One child chat.
 *
 * The column under a chat row is narrow, so the state shares the title's line
 * only in the panel: the sidebar gives the title the width and puts the state
 * under it. Its delete sits in the row's own menu, where the lists put it.
 */
export function SubagentRow({
  subagent,
  active = false,
  variant = "sidebar",
  deleting = false,
  onDelete,
  canManage = true,
  onSelect,
}: {
  subagent: SubagentSummary;
  active?: boolean;
  variant?: "sidebar" | "panel";
  deleting?: boolean;
  onDelete?: () => void;
  canManage?: boolean;
  /** Open the child inline instead of navigating to its page. */
  onSelect?: () => void;
}) {
  const panel = variant === "panel";
  const body = (
    <>
      <span className="flex min-w-0 items-center gap-1.5">
        <StatusMark status={subagent.status} />
        <span className="min-w-0 flex-1 truncate text-xs font-medium">{subagent.title}</span>
        {panel && (
          <span className="text-muted-foreground shrink-0 text-[10px]">
            {statusText(subagent)}
          </span>
        )}
      </span>
      <span className="text-muted-foreground truncate text-[10px]">
        {panel
          ? `${subagent.name} · ${subagent.roleLabel} · ${subagent.messageCount} ${
              subagent.messageCount === 1 ? "message" : "messages"
            }`
          : `${subagent.name} · ${statusText(subagent)}`}
      </span>
    </>
  );
  const bodyClass = cn(
    "flex min-w-0 flex-1 flex-col gap-0.5",
    panel ? "px-2 py-1.5" : "py-1 pr-1 pl-9",
  );

  return (
    <div
      aria-busy={deleting || undefined}
      className={cn(
        "flex min-w-0 items-center gap-1 rounded-lg transition-colors duration-150",
        deleting
          ? "pointer-events-none opacity-60"
          : active
            ? "bg-accent/70 text-foreground"
            : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
      )}
    >
      {onSelect ? (
        <button type="button" onClick={onSelect} className={cn(bodyClass, "text-left")}>
          {body}
        </button>
      ) : (
        <Link href={subagent.href} aria-current={active ? "page" : undefined} className={bodyClass}>
          {body}
        </Link>
      )}
      {canManage && onDelete ? (
        <ChatRowMenu
          title={subagent.title}
          busy={deleting ? "delete" : null}
          onDelete={onDelete}
          deleteLabel="Delete subagent"
        />
      ) : null}
    </div>
  );
}
