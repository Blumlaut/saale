"use client";

import type { ReactNode } from "react";
import { GlassPanel } from "@/components/ui/glass-panel";
import { Skeleton, SkeletonRegion } from "@/components/ui/skeleton";
import { SessionSidebar } from "@/components/chat/session-sidebar";
import { ProjectStatusPane, ProjectStatusSkeleton } from "./project-status-pane";
import { cn } from "@/lib/utils";
import type { ProjectHeaderInfo } from "./use-project-header";

/**
 * A code project with no chat open: its chats and what the repository is doing.
 *
 * A documents project has no page of its own. Its rail and its reader are the
 * same tree its chats use, so opening one leaves the folder where it was.
 */
export function ProjectPage({
  projectId,
  project,
  error,
  onNewChat,
  headerAction,
}: {
  projectId: string;
  /** The project the layout already read, so the page does not ask again. */
  project: ProjectHeaderInfo | null;
  error: string | null;
  onNewChat: () => void;
  /** A control in the status pane header, like the settings entry. */
  headerAction?: ReactNode;
}) {
  if (error) {
    return (
      <GlassPanel className="flex min-h-0 flex-1 items-center justify-center p-6">
        <p className="text-destructive max-w-sm text-center text-sm break-words">{error}</p>
      </GlassPanel>
    );
  }

  if (!project) {
    return (
      <SkeletonRegion
        label="Opening the project"
        className="flex min-h-0 flex-1 gap-3 overflow-hidden"
      >
        <GlassPanel className="flex h-full min-h-0 w-full flex-col overflow-hidden md:w-64 md:shrink-0">
          <div className="border-border/30 flex shrink-0 items-center gap-2 border-b px-3 py-2">
            <div className="min-w-0 flex-1 space-y-1.5">
              <Skeleton className="h-3.5 w-28 rounded-md" />
              <Skeleton className="h-2.5 w-20 rounded-md" />
            </div>
          </div>
          <div className="flex flex-col gap-1 p-2">
            {[0, 1, 2].map((index) => (
              <div key={index} className="space-y-1.5 rounded-lg px-2 py-2">
                <Skeleton className={cn("h-3 rounded-md", index === 1 ? "w-2/3" : "w-3/4")} />
                <Skeleton className="h-2.5 w-1/2 rounded-md" />
              </div>
            ))}
          </div>
        </GlassPanel>
        <GlassPanel className="hidden min-h-0 min-w-0 flex-1 flex-col overflow-hidden md:flex">
          <div className="border-border/30 flex shrink-0 items-center gap-2 border-b px-3 py-2">
            <div className="min-w-0 flex-1 space-y-1.5">
              <Skeleton className="h-3.5 w-40 rounded-md" />
              <Skeleton className="h-2.5 w-56 rounded-md" />
            </div>
          </div>
          <ProjectStatusSkeleton />
        </GlassPanel>
      </SkeletonRegion>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 gap-3 overflow-hidden">
      {/* Phones show only the chat list; the header button starts a new chat,
          so the empty state only earns its half at md and up. */}
      <div className="min-w-0 flex-1 md:w-64 md:flex-none">
        <SessionSidebar projectId={projectId} onNewChat={onNewChat} />
      </div>
      <div className="hidden min-w-0 flex-1 md:block">
        <ProjectStatusPane project={project} headerAction={headerAction} />
      </div>
    </div>
  );
}
