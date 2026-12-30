"use client";

import type { ReactNode } from "react";
import { useCallback, useEffect, useState } from "react";
import { ExternalLink, GitBranch, GitMerge, GitPullRequest, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { GlassPanel } from "@/components/ui/glass-panel";
import { Skeleton, SkeletonRegion, SkeletonRow } from "@/components/ui/skeleton";
import { fetchJson } from "@/lib/http";
import { formatRelativeDate } from "@/lib/format";
import {
  pullRequestMerged,
  pullRequestStateLabel,
  pullRequestStateTone,
} from "@/components/coder/pull-request-badge";
import { cn } from "@/lib/utils";
import type { ProjectState } from "@/lib/coder/project-state";
import { SectionTitle } from "./section-title";
import type { ProjectHeaderInfo } from "./use-project-header";

/** How often the pane re-reads while it is on screen. */
const POLL_MS = 20_000;

/** The pane's body while its first read is in flight. */
export function ProjectStatusSkeleton() {
  return (
    <>
      <div className="border-border/30 flex items-center gap-2 border-b px-4 py-2.5">
        <Skeleton className="h-3.5 w-3.5 shrink-0 rounded-md" />
        <Skeleton className="h-3 w-24 rounded-md" />
        <Skeleton className="h-3 w-36 rounded-md" />
      </div>
      <div className="flex items-center gap-2 px-4 pt-3 pb-1">
        <Skeleton className="h-2.5 w-20 rounded-md" />
      </div>
      <SkeletonRow index={0} className="px-4" />
      <SkeletonRow index={1} className="px-4" />
      <div className="flex items-center gap-2 px-4 pt-3 pb-1">
        <Skeleton className="h-2.5 w-16 rounded-md" />
      </div>
      <SkeletonRow index={2} className="px-4" />
      <SkeletonRow index={3} className="px-4" />
      <SkeletonRow index={4} className="px-4" />
      <div className="flex items-center gap-2 px-4 pt-3 pb-1">
        <Skeleton className="h-2.5 w-14 rounded-md" />
      </div>
      <SkeletonRow index={1} className="px-4" trailing />
      <SkeletonRow index={3} className="px-4" trailing />
    </>
  );
}

/**
 * What the project is doing, beside its chat list.
 *
 * The chat list is where work happens; this is what the work has come to. A
 * chat's branch and its pull request live here because the list has no room for
 * either, and the ports name the chat that serves them.
 */
export function ProjectStatusPane({
  project,
  headerAction,
}: {
  project: ProjectHeaderInfo;
  /** A control beside the refresh button, like the settings entry. */
  headerAction?: ReactNode;
}) {
  const [state, setState] = useState<ProjectState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setRefreshing(true);
    try {
      const body = await fetchJson<ProjectState>(
        `/api/coder/projects/${encodeURIComponent(project.id)}/status`,
      );
      setState(body);
      setError(null);
    } catch (err) {
      console.error(`Failed to read the state of ${project.id}:`, err);
      setError(err instanceof Error ? err.message : "Could not read the project.");
    } finally {
      setRefreshing(false);
    }
  }, [project.id]);

  useEffect(() => {
    void load();
    const interval = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, POLL_MS);
    return () => clearInterval(interval);
  }, [load]);

  const checkout = state?.checkout ?? null;

  return (
    <GlassPanel className="flex h-full min-h-0 flex-col overflow-hidden">
      <div className="border-border/30 flex shrink-0 items-center gap-2 border-b px-3 py-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{project.name}</p>
          <p className="text-muted-foreground truncate font-mono text-[10px]">
            {project.repoPath}
            {project.originUrl ? ` · ${project.originUrl}` : ""}
          </p>
        </div>
        {headerAction}
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Refresh the project"
          onClick={() => void load()}
          disabled={refreshing}
        >
          <RefreshCw className={refreshing ? "h-4 w-4 animate-spin" : "h-4 w-4"} />
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {error && <p className="text-destructive px-4 py-3 text-xs break-words">{error}</p>}

        {!error && !state && (
          <SkeletonRegion label="Reading the project">
            <ProjectStatusSkeleton />
          </SkeletonRegion>
        )}

        {!error && state && !checkout && (
          <p className="text-muted-foreground px-4 py-3 text-xs">
            Nothing here yet. Start a chat to begin.
          </p>
        )}

        {checkout && (
          <div className="border-border/30 bg-muted/30 flex items-center gap-2 border-b px-4 py-2.5">
            <GitBranch className="text-muted-foreground h-3.5 w-3.5 shrink-0" />
            <span className="font-mono text-xs">{checkout.branch || "—"}</span>
            <span className="text-muted-foreground text-[11px] tabular-nums">
              {checkout.ahead} ahead · {checkout.behind} behind
              {checkout.upstream ? ` ${checkout.upstream}` : ""}
              {checkout.changes > 0 ? ` · ${checkout.changes} changed` : ""}
            </span>
          </div>
        )}

        {state && state.pullRequests.length > 0 && (
          <>
            <SectionTitle
              label="Pull requests"
              note={`${state.pullRequests.length}`}
              className="px-4 pt-3 pb-1"
              noteClassName="ml-auto tabular-nums"
            />
            {state.pullRequests.map((pullRequest) => (
              <a
                key={pullRequest.sessionId}
                href={pullRequest.url}
                target="_blank"
                rel="noreferrer"
                className="hover:bg-accent/60 flex items-center gap-2 px-4 py-1.5 transition-colors duration-150"
              >
                {pullRequestMerged(pullRequest) ? (
                  <GitMerge
                    className={cn("h-3.5 w-3.5 shrink-0", pullRequestStateTone(pullRequest))}
                  />
                ) : (
                  <GitPullRequest
                    className={cn("h-3.5 w-3.5 shrink-0", pullRequestStateTone(pullRequest))}
                  />
                )}
                <span className="text-muted-foreground shrink-0 text-[11px] tabular-nums">
                  #{pullRequest.number}
                </span>
                <span className={cn("shrink-0 text-[11px]", pullRequestStateTone(pullRequest))}>
                  {pullRequestStateLabel(pullRequest)}
                </span>
                <span className="min-w-0 flex-1 truncate text-xs">{pullRequest.title}</span>
                <ExternalLink className="text-muted-foreground h-3 w-3 shrink-0" />
              </a>
            ))}
          </>
        )}

        {state && state.commits.length > 0 && (
          <>
            <SectionTitle
              label="Recent commits"
              note={checkout?.branch ?? null}
              className="px-4 pt-3 pb-1"
              noteClassName="ml-auto tabular-nums"
            />
            {state.commits.map((commit) => (
              <div key={commit.sha} className="flex items-center gap-2 px-4 py-1.5">
                <span className="text-muted-foreground w-16 shrink-0 text-[11px] tabular-nums">
                  {commit.shortSha}
                </span>
                <span className="min-w-0 flex-1 truncate text-xs">{commit.subject}</span>
                <span className="text-muted-foreground shrink-0 text-[10px] tabular-nums">
                  {commit.date ? formatRelativeDate(new Date(commit.date)) : ""}
                </span>
              </div>
            ))}
          </>
        )}

        {state && state.ports.length > 0 && (
          <>
            <SectionTitle
              label="Ports"
              note={`${state.ports.length} running`}
              className="px-4 pt-3 pb-1"
              noteClassName="ml-auto tabular-nums"
            />
            {state.ports.map((port) => (
              <div key={port.port} className="flex items-center gap-2 px-4 py-1.5">
                <span className="w-12 shrink-0 text-[11px] tabular-nums">{port.port}</span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs">{port.chatTitle ?? "the project's checkout"}</p>
                  {port.command ? (
                    <p className="text-muted-foreground truncate font-mono text-[10px]">
                      {port.command}
                    </p>
                  ) : null}
                </div>
                {port.url ? (
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Open port ${port.port}`}
                    render={<a href={port.url} target="_blank" rel="noreferrer" />}
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </Button>
                ) : null}
              </div>
            ))}
          </>
        )}
      </div>

      <div className="border-border/30 flex shrink-0 items-center gap-2 border-t px-4 py-2">
        <span className="text-muted-foreground truncate text-[10px] tabular-nums">
          {[
            `${project.chats.length} ${project.chats.length === 1 ? "chat" : "chats"}`,
            checkout
              ? checkout.changes
                ? `${checkout.changes} changed`
                : "No unsaved changes"
              : null,
            state?.setup.script
              ? state.setup.ranAt
                ? `Setup finished ${formatRelativeDate(new Date(state.setup.ranAt))}`
                : "Setup has not run"
              : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </div>
    </GlassPanel>
  );
}
