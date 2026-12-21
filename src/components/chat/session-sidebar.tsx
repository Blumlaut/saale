"use client";

import type { ReactNode } from "react";
import { useRouter } from "next/navigation";
import { GlassPanel } from "@/components/ui/glass-panel";
import { SkeletonRows } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { ChevronLeft, MessageSquarePlus } from "lucide-react";
import {
  ChatSelectionBar,
  ChatSessionDialogs,
  ChatSessionRows,
  useChatSessionList,
} from "@/components/chat/chat-session-list";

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

/** The projects index: the step above a project's own page. */
const PROJECTS_INDEX = { href: "/dashboard/coder", label: "All projects" };

/** The project page a chat belongs to: the step above a project's chat. */
export function projectUp(projectId: string): { href: string; label: string } {
  return { href: `/dashboard/coder/${projectId}`, label: "Back to the project" };
}

/**
 * One user's chat list, in the chat view and in a coder project.
 *
 * The rows, selection and dialogs are the shared chat list; this adds the
 * panel's own header, new-chat action and loading state around them.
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
  const list = useChatSessionList({ projectId, activeSessionId });
  const header = list.header;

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
        {list.loading ? (
          <SkeletonRows
            label="Loading your chats"
            rows={6}
            leading="none"
            trailing
            className="px-2 py-1"
            rowClassName="px-2 py-2"
          />
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto px-2 py-1">
            <ChatSessionRows
              list={list}
              empty={
                <div className="flex flex-col items-center justify-center py-8 text-center">
                  <p className="text-muted-foreground text-sm">No conversations yet</p>
                </div>
              }
            />
          </div>
        )}
      </div>

      <ChatSelectionBar list={list} />
      <ChatSessionDialogs list={list} />
    </GlassPanel>
  );
}
