"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Bot, ChevronRight, Loader2 } from "lucide-react";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { fetchJson } from "@/lib/http";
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
  if (subagent.status === "waiting") return "needs approval";
  if (subagent.status === "running") return subagent.activeToolName ?? "working";
  return formatRelativeDate(subagent.lastActivityAt);
}

/**
 * One row per child chat.
 *
 * The list is read when it is opened and again while it is open, so a sidebar
 * that never shows a child costs nothing.
 */
export function SubagentRows({
  sessionId,
  count = 0,
  activeSessionId,
  variant = "sidebar",
  defaultOpen = false,
  enabled = true,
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
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [subagents, setSubagents] = useState<SubagentSummary[] | null>(null);
  const [loading, setLoading] = useState(false);
  // The panel's copy has no fold: its tab is the fold, so it reads right away.
  const visible = enabled && (open || variant === "panel");

  const reload = useCallback(async () => {
    try {
      const data = await fetchJson<{ subagents: SubagentSummary[] }>(
        `/api/chat/sessions/${sessionId}/subagents`,
      );
      setSubagents(data.subagents);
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

  const running = (subagents ?? []).some((subagent) => subagent.status === "running");
  // What the list actually holds once it has been read, the server's count before.
  const total = subagents?.length ?? count ?? 0;

  if (variant === "panel") {
    return <SubagentPanelList subagents={subagents} loading={loading} />;
  }

  return (
    <div className="flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        aria-label={open ? `Hide ${total} subagents` : `Show ${total} subagents`}
        onClick={() => setOpen((value) => !value)}
        className="group text-muted-foreground hover:bg-accent/60 hover:text-foreground flex w-full items-center gap-1.5 rounded-lg py-1 pr-2 pl-7 text-left text-xs transition-colors duration-150"
      >
        <ChevronRight
          className={cn("h-3 w-3 shrink-0 transition-transform duration-150", open && "rotate-90")}
        />
        <Bot className="h-3 w-3 shrink-0" />
        <span className="min-w-0 flex-1 truncate">
          {total} {total === 1 ? "subagent" : "subagents"}
        </span>
        {running && !open && (
          <Spinner
            className="text-muted-foreground h-3 w-3 shrink-0"
            label="A subagent is running"
          />
        )}
      </button>

      {open && (
        <div className="flex flex-col">
          {subagents === null ? (
            <div className="flex items-center gap-2 py-1.5 pl-7">
              <Loader2 className="text-muted-foreground h-3 w-3 animate-spin" />
              <span className="text-muted-foreground text-xs">Reading…</span>
            </div>
          ) : (
            subagents.map((subagent) => (
              <Link
                key={subagent.id}
                href={subagent.href}
                aria-current={subagent.id === activeSessionId ? "page" : undefined}
                className={cn(
                  "flex min-w-0 items-center gap-1.5 rounded-lg py-1 pr-2 pl-9 text-xs transition-colors duration-150",
                  subagent.id === activeSessionId
                    ? "bg-accent/70 text-foreground"
                    : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                )}
              >
                <StatusMark status={subagent.status} />
                <span className="min-w-0 flex-1 truncate">{subagent.title}</span>
                <span className="text-muted-foreground shrink-0 text-[10px]">
                  {statusText(subagent)}
                </span>
              </Link>
            ))
          )}
        </div>
      )}
    </div>
  );
}

/** The panel's copy: no fold, because the tab is the fold. */
function SubagentPanelList({
  subagents,
  loading,
}: {
  subagents: SubagentSummary[] | null;
  loading: boolean;
}) {
  if (subagents === null) {
    return (
      <div className="flex items-center gap-2 px-3 py-3">
        {loading && <Loader2 className="text-muted-foreground h-3.5 w-3.5 animate-spin" />}
        <span className="text-muted-foreground text-xs">Reading the subagents…</span>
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
        <Link
          key={subagent.id}
          href={subagent.href}
          className="hover:bg-accent/60 flex min-w-0 flex-col gap-0.5 rounded-lg px-2 py-1.5 transition-colors duration-150"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <StatusMark status={subagent.status} />
            <span className="min-w-0 flex-1 truncate text-xs font-medium">{subagent.title}</span>
            <span className="text-muted-foreground shrink-0 text-[10px]">
              {statusText(subagent)}
            </span>
          </span>
          <span className="text-muted-foreground truncate pl-3.5 text-[10px]">
            {subagent.roleLabel} · {subagent.messageCount} messages
          </span>
        </Link>
      ))}
    </div>
  );
}
