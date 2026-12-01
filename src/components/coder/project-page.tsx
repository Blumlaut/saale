"use client";

import { useEffect, useState } from "react";
import { GlassPanel } from "@/components/ui/glass-panel";
import { fetchJson } from "@/lib/http";
import { normalizeProjectKind, type ProjectKind } from "@/lib/coder/project-kind";
import { SessionSidebar } from "@/components/chat/session-sidebar";
import { ProjectDocuments } from "./project-documents";
import { ProjectStatusPane } from "./project-status-pane";

/** What a project page needs about the project itself. */
export interface ProjectHeaderInfo {
  id: string;
  name: string;
  repoPath: string;
  originUrl: string | null;
  defaultBranch: string;
  kind: ProjectKind;
  chatMode: string;
  /** The project's chats, newest first, for the rail of a documents project. */
  chats: { id: string; title: string; lastActivityAt: string }[];
}

interface DetailResponse {
  project: {
    id: string;
    name: string;
    repoPath: string;
    originUrl: string | null;
    defaultBranch: string;
    kind?: string;
    chatMode: string;
  };
  chats: { id: string; title: string; lastActivityAt: string }[];
}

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
  const [project, setProject] = useState<ProjectHeaderInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    fetchJson<DetailResponse>(`/api/coder/projects/${encodeURIComponent(projectId)}`)
      .then((body) => {
        if (cancelled) return;
        setProject({
          id: body.project.id,
          name: body.project.name,
          repoPath: body.project.repoPath,
          originUrl: body.project.originUrl,
          defaultBranch: body.project.defaultBranch,
          kind: normalizeProjectKind(body.project.kind),
          chatMode: body.project.chatMode,
          chats: body.chats ?? [],
        });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        console.error(`Failed to load project ${projectId}:`, err);
        setError(err instanceof Error ? err.message : "Could not open this project.");
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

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
    return <ProjectDocuments project={project} onNewChat={onNewChat} />;
  }

  return (
    <div className="flex min-h-0 flex-1 gap-4 overflow-hidden">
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
