"use client";

import { GlassPanel } from "@/components/ui/glass-panel";
import { SessionSidebar } from "@/components/chat/session-sidebar";
import { ProjectDocuments } from "./project-documents";
import { ProjectStatusPane } from "./project-status-pane";
import { useProjectHeader } from "./use-project-header";

/**
 * A project with no chat open.
 *
 * What is here is decided by the kind: a documents project opens its reader,
 * a code project opens the chat list and what the repository is doing. One page
 * for both would have to show neither well.
 */
export function ProjectPage({
  projectId,
  onNewChat,
}: {
  projectId: string;
  onNewChat: () => void;
}) {
  const { project, error } = useProjectHeader(projectId);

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

  if (project.kind === "docs") {
    return <ProjectDocuments project={project} />;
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
