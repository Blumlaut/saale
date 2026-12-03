"use client";

import { GlassPanel } from "@/components/ui/glass-panel";
import { SessionSidebar } from "@/components/chat/session-sidebar";
import { ProjectStatusPane } from "./project-status-pane";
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
}: {
  projectId: string;
  /** The project the layout already read, so the page does not ask again. */
  project: ProjectHeaderInfo | null;
  error: string | null;
  onNewChat: () => void;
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
      <GlassPanel className="flex min-h-0 flex-1 items-center justify-center p-6">
        <p className="text-muted-foreground text-sm">Opening the project…</p>
      </GlassPanel>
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
        <ProjectStatusPane project={project} />
      </div>
    </div>
  );
}
