"use client";

import { useRouter } from "next/navigation";
import { ChevronLeft, CircleDot, GitPullRequest, PinOff, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { GlassPanel } from "@/components/ui/glass-panel";
import {
  ChatSelectionBar,
  ChatSessionDialogs,
  ChatSessionRows,
  useChatSessionList,
} from "@/components/chat/chat-session-list";
import { createChatSession } from "@/lib/chat-session";
import {
  threadListLabels,
  threadListQuery,
  threadParam,
  threadQuery,
  type ThreadKind,
  type ThreadListKind,
  type ThreadRef,
} from "@/lib/coder/issue-path";
import {
  THREAD_LIST_PAGE_SIZE,
  type PinnedThread,
  type RepoThreadWithTriage,
} from "@/lib/coder/issue-types";
import type { GithubRepoRef } from "@/lib/coder/remote-url";
import { cn } from "@/lib/utils";
import { GroupHeading, RailRow } from "./rail";
import { threadStateChip } from "./thread-state";
import { setThreadPin, useProjectIssues } from "./use-project-issues";
import type { ProjectHeaderInfo } from "./use-project-header";

/** The colour a thread's state earns, for the icon of a pull request row. */
function threadTone(thread: RepoThreadWithTriage): string | undefined {
  return thread.kind === "pr" ? threadStateChip(thread).tone : undefined;
}

/**
 * A code project's rail: entries for its GitHub issues and pull requests, the
 * threads the user pinned under each, then its chats.
 *
 * Issues and pull requests are lists behind their own row, because a busy
 * repository has more of them than a narrow column can carry. Pinning a thread
 * from a list puts it here, under the list it belongs to.
 */
export function ProjectCodeRail({
  project,
  repo,
  activeThread,
  activeList,
  activeSessionId,
  className,
}: {
  project: ProjectHeaderInfo;
  repo: GithubRepoRef;
  /** The thread the URL carries, highlighted in the list. */
  activeThread: ThreadRef | null;
  /** The issues or pull requests list the URL carries. */
  activeList: ThreadListKind | null;
  /** The chat the URL carries, highlighted in the list. */
  activeSessionId?: string | undefined;
  className?: string;
}) {
  const router = useRouter();
  const { data, error, refreshing, refresh } = useProjectIssues(project.id);
  const chats = useChatSessionList({
    projectId: project.id,
    activeSessionId,
    initialSessions: project.chats,
  });

  const threads: RepoThreadWithTriage[] = data?.threads ?? [];
  const pins = data?.pins ?? [];
  const viewError = error ?? data?.error ?? null;
  const open = data !== null && viewError === null;

  const openThread = (kind: ThreadKind, number: number) => {
    router.push(`/dashboard/coder/${project.id}${threadQuery(kind, number)}`);
  };
  const openList = (list: ThreadListKind) => {
    router.push(`/dashboard/coder/${project.id}${threadListQuery(list)}`);
  };

  const isActive = (thread: { kind: ThreadKind; number: number }) =>
    activeThread !== null &&
    activeThread.kind === thread.kind &&
    activeThread.number === thread.number;

  const chatHref = (chatId: string) => `/dashboard/coder/${project.id}/${chatId}`;

  const startChat = async () => {
    try {
      const chat = await createChatSession({ projectId: project.id });
      router.push(chatHref(chat.id));
    } catch (err) {
      console.error(`Failed to start a chat in ${project.name}:`, err);
    }
  };

  const unpin = async (pin: PinnedThread) => {
    try {
      await setThreadPin(project.id, pin.kind, pin.number, false);
    } catch (err) {
      console.error(`Failed to unpin ${pin.kind} #${pin.number} of ${project.name}:`, err);
      toast.error("Could not unpin it", {
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const countOf = (kind: ThreadKind) => {
    const count = threads.filter((thread) => thread.kind === kind).length;
    return count >= THREAD_LIST_PAGE_SIZE ? `${count}+` : String(count);
  };

  const pinnedRows = (kind: ThreadKind) =>
    pins
      .filter((pin) => pin.kind === kind)
      .map((pin) => {
        const live = threads.find(
          (thread) => thread.kind === pin.kind && thread.number === pin.number,
        );
        const noun = threadListLabels(kind === "issue" ? "issues" : "pulls").one;
        return (
          <RailRow
            key={threadParam(pin.kind, pin.number)}
            icon={
              pin.kind === "pr" ? (
                <GitPullRequest className={cn("h-3.5 w-3.5", live && threadTone(live))} />
              ) : (
                <CircleDot
                  className={cn(
                    "h-3.5 w-3.5",
                    live?.triage?.status === "pending" && "text-primary",
                    live && threadTone(live),
                  )}
                />
              )
            }
            name={live?.title ?? pin.title}
            note={`#${pin.number}`}
            active={isActive(pin)}
            onClick={() => openThread(pin.kind, pin.number)}
            actions={
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`Unpin ${noun} #${pin.number} from the rail`}
                title="Unpin"
                onClick={() => void unpin(pin)}
              >
                <PinOff className="h-3 w-3" />
              </Button>
            }
          />
        );
      });

  const issuePins = pinnedRows("issue");
  const pullPins = pinnedRows("pr");

  return (
    <GlassPanel
      className={cn(
        "flex min-h-0 w-full flex-col overflow-hidden rounded-none border-0 md:rounded-2xl",
        className,
      )}
    >
      <div className="border-border/30 flex shrink-0 items-center gap-1 border-b px-2 py-2">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="All projects"
          onClick={() => router.push("/dashboard/coder")}
        >
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{project.name}</p>
          <p className="text-muted-foreground truncate text-xs">
            {repo.owner}/{repo.name}
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Refresh issues and pull requests"
          onClick={() => void refresh()}
          disabled={refreshing}
        >
          <RefreshCw className={refreshing ? "h-4 w-4 animate-spin" : "h-4 w-4"} />
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-1">
        {viewError && <p className="text-destructive px-2 py-2 text-xs break-words">{viewError}</p>}

        <RailRow
          icon={<CircleDot className="h-3.5 w-3.5" />}
          name="Issues"
          {...(open ? { note: countOf("issue") } : {})}
          active={activeList === "issues" || activeThread?.kind === "issue"}
          onClick={() => openList("issues")}
        />
        {issuePins.length > 0 && (
          <div className="border-border/40 ml-3 flex flex-col gap-0.5 border-l pl-1">
            {issuePins}
          </div>
        )}

        <RailRow
          icon={<GitPullRequest className="h-3.5 w-3.5" />}
          name="Pull requests"
          {...(open ? { note: countOf("pr") } : {})}
          active={activeList === "pulls" || activeThread?.kind === "pr"}
          onClick={() => openList("pulls")}
        />
        {pullPins.length > 0 && (
          <div className="border-border/40 ml-3 flex flex-col gap-0.5 border-l pl-1">
            {pullPins}
          </div>
        )}

        <GroupHeading
          label="Chats"
          count={chats.sessions.length}
          action={{ label: "New chat", onClick: () => void startChat() }}
        />
        <ChatSessionRows
          list={chats}
          empty={
            <p className="text-muted-foreground px-2 py-2 text-xs">
              No chats yet. One works in a checkout of this repo.
            </p>
          }
        />
      </div>

      <ChatSelectionBar list={chats} />
      <ChatSessionDialogs list={chats} />
    </GlassPanel>
  );
}
