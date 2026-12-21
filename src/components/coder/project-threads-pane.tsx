"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  ChevronLeft,
  CircleDot,
  ExternalLink,
  GitPullRequest,
  MessageSquare,
  Pin,
  PinOff,
  RefreshCw,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { GlassPanel } from "@/components/ui/glass-panel";
import { SkeletonRows } from "@/components/ui/skeleton";
import { formatRelativeDate } from "@/lib/format";
import {
  threadKindOfList,
  threadListLabels,
  threadQuery,
  type ThreadListKind,
} from "@/lib/coder/issue-path";
import type { RepoThreadWithTriage } from "@/lib/coder/issue-types";
import type { GithubRepoRef } from "@/lib/coder/remote-url";
import { cn } from "@/lib/utils";
import { threadStateChip } from "./thread-state";
import { setThreadPin, useProjectIssues } from "./use-project-issues";
import type { ProjectHeaderInfo } from "./use-project-header";

/**
 * A project's open issues or pull requests, listed beside its rail.
 *
 * A busy repository has more threads than a rail row can carry, so the list
 * lives here: every open thread of one kind, the newest activity first, and a
 * pin on each row that puts it on the rail.
 */
export function ProjectThreadsPane({
  project,
  repo,
  list,
}: {
  project: ProjectHeaderInfo;
  repo: GithubRepoRef;
  list: ThreadListKind;
}) {
  const router = useRouter();
  const { data, error, refreshing, refresh } = useProjectIssues(project.id);
  const [changingPin, setChangingPin] = useState<string | null>(null);

  const threadKind = threadKindOfList(list);
  const copy = threadListLabels(list);
  const threads: RepoThreadWithTriage[] = (data?.threads ?? []).filter(
    (thread) => thread.kind === threadKind,
  );
  const pins = data?.pins ?? [];
  const viewError = error ?? data?.error ?? null;
  const openUrl = `${repo.url}/${copy.repoPath}`;

  const isPinned = (thread: RepoThreadWithTriage) =>
    pins.some((pin) => pin.kind === thread.kind && pin.number === thread.number);

  const togglePin = async (thread: RepoThreadWithTriage) => {
    const key = `${thread.kind}-${thread.number}`;
    if (changingPin) return;
    setChangingPin(key);
    try {
      await setThreadPin(project.id, thread.kind, thread.number, !isPinned(thread));
    } catch (err) {
      console.error(`Failed to change the pin of ${thread.kind} #${thread.number}:`, err);
      toast.error(`Could not pin the ${copy.one}`, {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setChangingPin(null);
    }
  };

  return (
    <GlassPanel className="flex h-full min-h-0 w-full flex-col overflow-hidden">
      <div className="border-border/30 flex shrink-0 items-center gap-2 border-b px-3 py-2">
        <Button
          variant="ghost"
          size="icon-xs"
          className="md:hidden"
          aria-label="Back to the project"
          onClick={() => router.push(`/dashboard/coder/${project.id}`)}
        >
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-medium">{copy.title}</p>
          <p className="text-muted-foreground truncate font-mono text-[10px]">
            {repo.owner}/{repo.name}
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={`Refresh ${copy.many}`}
          onClick={() => void refresh()}
          disabled={refreshing}
        >
          <RefreshCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} />
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          nativeButton={false}
          aria-label={`All ${copy.many} on GitHub`}
          render={<a href={openUrl} target="_blank" rel="noreferrer" />}
        >
          <ExternalLink className="h-3.5 w-3.5" />
        </Button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-2">
        {viewError && <p className="text-destructive px-1 py-2 text-xs break-words">{viewError}</p>}
        {!viewError && !data && (
          <SkeletonRows
            label={`Reading the ${copy.many}`}
            rows={7}
            className="px-1"
            rowClassName="px-2 py-2"
          />
        )}
        {data && !viewError && threads.length === 0 && (
          <p className="text-muted-foreground px-1 py-2 text-xs">No open {copy.many}.</p>
        )}

        {threads.map((thread) => {
          const state = threadStateChip(thread);
          const pinned = isPinned(thread);
          const key = `${thread.kind}-${thread.number}`;
          return (
            <div
              key={key}
              className="hover:bg-accent/60 flex items-center gap-1 rounded-md pr-1 transition-colors duration-150"
            >
              <button
                type="button"
                onClick={() =>
                  router.push(
                    `/dashboard/coder/${project.id}${threadQuery(thread.kind, thread.number)}`,
                  )
                }
                className="flex min-w-0 flex-1 items-start gap-2 rounded-md px-2 py-2 text-left"
              >
                <span
                  className={cn(
                    "mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center",
                    state.tone,
                  )}
                >
                  {thread.kind === "pr" ? (
                    <GitPullRequest className="h-3.5 w-3.5" />
                  ) : (
                    <CircleDot className="h-3.5 w-3.5" />
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-baseline gap-1.5">
                    <span className="truncate text-xs font-medium">{thread.title}</span>
                    <span className="text-muted-foreground shrink-0 text-[10px] tabular-nums">
                      #{thread.number}
                    </span>
                  </span>
                  <span className="text-muted-foreground mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
                    <span className={cn("inline-flex items-center gap-1", state.tone)}>
                      {state.label}
                    </span>
                    {thread.author ? <span>@{thread.author}</span> : null}
                    <span>updated {formatRelativeDate(new Date(thread.updatedAt))}</span>
                    {thread.commentCount > 0 ? (
                      <span className="inline-flex items-center gap-1">
                        <MessageSquare className="h-3 w-3" />
                        {thread.commentCount}
                      </span>
                    ) : null}
                    {thread.labels.slice(0, 3).map((label) => (
                      <span key={label} className="truncate">
                        {label}
                      </span>
                    ))}
                  </span>
                </span>
              </button>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={
                  pinned
                    ? `Unpin ${copy.one} #${thread.number}`
                    : `Pin ${copy.one} #${thread.number}`
                }
                title={pinned ? "Unpin" : "Pin to the rail"}
                disabled={changingPin === key}
                onClick={() => void togglePin(thread)}
              >
                {pinned ? <PinOff className="h-3 w-3" /> : <Pin className="h-3 w-3" />}
              </Button>
            </div>
          );
        })}
      </div>
    </GlassPanel>
  );
}
