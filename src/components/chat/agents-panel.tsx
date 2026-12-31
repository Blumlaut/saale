"use client";

import { useCallback, useEffect, useState } from "react";
import { Bot, MessageSquarePlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { fetchJson, postJson } from "@/lib/http";
import { SIDE_CHAT_ORIGIN } from "@/lib/chat/origins";
import type { SubagentSummary } from "@/lib/chat/subagents";
import { SubagentRow, useSubagentDelete } from "./subagent-rows";
import { SideChatView } from "./side-chat-view";

/** How often an open panel re-reads what its children are doing. */
const SUBAGENTS_POLL_MS = 5_000;

/**
 * The Agents tab: the children a chat has started, and the side chats the
 * user opened to ask about it.
 *
 * A side chat opens inline here, so a question never takes the main chat off
 * screen. Every other child keeps its own page, like the sidebar fold.
 */
export function AgentsPanel({
  sessionId,
  enabled = true,
  canManage = true,
}: {
  sessionId: string;
  /** False keeps the list off the wire, for a tab that is not on screen. */
  enabled?: boolean;
  canManage?: boolean;
}) {
  const [subagents, setSubagents] = useState<SubagentSummary[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const { deleting, setPendingDelete, dialog } = useSubagentDelete({
    setSubagents,
    onDeleted: (going) => {
      if (selectedId && going.has(selectedId)) setSelectedId(null);
    },
  });

  const reload = useCallback(async () => {
    try {
      const data = await fetchJson<{ subagents: SubagentSummary[] }>(
        `/api/chat/sessions/${sessionId}/subagents`,
      );
      setSubagents(data.subagents);
    } catch (err) {
      console.error(`Failed to load the subagents of ${sessionId}:`, err);
    }
  }, [sessionId]);

  useEffect(() => {
    if (!enabled) return;
    void reload();
    const interval = setInterval(() => {
      if (document.visibilityState === "visible") void reload();
    }, SUBAGENTS_POLL_MS);
    return () => clearInterval(interval);
  }, [enabled, reload]);

  const createSideChat = async () => {
    setCreating(true);
    setError("");
    try {
      const data = await postJson<{ subagent: { id: string; title: string } }>(
        `/api/chat/sessions/${sessionId}/subagents`,
        {},
      );
      setSelectedId(data.subagent.id);
      void reload();
    } catch (err) {
      console.error(`Failed to open a side chat on ${sessionId}:`, err);
      setError(err instanceof Error ? err.message : "Could not open a side chat");
    } finally {
      setCreating(false);
    }
  };

  const selected = subagents?.find(
    (child) => child.id === selectedId && child.origin === SIDE_CHAT_ORIGIN,
  );
  if (selectedId) {
    // The list may still be catching up with a fresh child, so the view
    // opens on the id and names it until the row lands.
    return (
      <SideChatView
        parentSessionId={sessionId}
        sessionId={selectedId}
        title={selected?.title ?? "Side chat"}
        onBack={() => setSelectedId(null)}
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {canManage && (
        <div className="border-border/30 flex shrink-0 items-center gap-2 border-b px-3 py-1.5">
          <span className="text-muted-foreground min-w-0 flex-1 truncate text-xs">
            {subagents
              ? `${subagents.length} ${subagents.length === 1 ? "subagent" : "subagents"}`
              : ""}
          </span>
          {error ? <p className="text-destructive min-w-0 text-xs break-words">{error}</p> : null}
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => void createSideChat()}
            disabled={creating}
            aria-label="New side chat"
            title="New side chat"
          >
            <MessageSquarePlus className="h-4 w-4" />
          </Button>
        </div>
      )}
      {subagents === null ? (
        <div className="flex items-center gap-2 px-3 py-3">
          <Spinner className="text-muted-foreground h-3.5 w-3.5" />
          <span className="text-muted-foreground text-xs">Loading subagents</span>
        </div>
      ) : subagents.length === 0 ? (
        <div className="flex flex-col items-center px-4 py-10 text-center">
          <Bot className="text-muted-foreground/50 mb-3 h-8 w-8" />
          <p className="text-sm font-medium">No subagents yet</p>
          <p className="text-muted-foreground mt-1 text-xs">
            Open a side chat to ask about this chat, or ask for a second opinion and the child chat
            appears here while it works.
          </p>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-2">
          {subagents.map((child) => (
            <SubagentRow
              key={child.id}
              subagent={child}
              variant="panel"
              deleting={deleting.has(child.id)}
              onDelete={() => setPendingDelete([child.id])}
              canManage={canManage}
              {...(child.origin === SIDE_CHAT_ORIGIN
                ? { onSelect: () => setSelectedId(child.id) }
                : {})}
            />
          ))}
        </div>
      )}
      {dialog}
    </div>
  );
}
