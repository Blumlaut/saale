"use client";

import { useCallback, useEffect, useState } from "react";
import { fetchJson } from "@/lib/http";
import { normalizeProjectKind, type ProjectKind } from "@/lib/coder/project-kind";

/** What a page about a project needs about the project itself. */
export interface ProjectHeaderInfo {
  id: string;
  name: string;
  repoPath: string;
  originUrl: string | null;
  defaultBranch: string;
  kind: ProjectKind;
  chatMode: string;
  /** Whether the viewer owns the project. Members get the shared part only. */
  isOwner: boolean;
  /** The project's chats as the project read had them, for the rail's first paint. */
  chats: { id: string; title: string; lastActivityAt: string; unread: boolean }[];
}

/** The detail the project endpoints answer with. */
interface DetailResponse {
  project: {
    id: string;
    name: string;
    repoPath: string;
    originUrl: string | null;
    defaultBranch: string;
    kind?: string;
    chatMode: string;
    isOwner?: boolean;
  };
  chats: { id: string; title: string; lastActivityAt: string; unread: boolean }[];
}

/**
 * A project and its chats, read once, with what went wrong when it fails.
 *
 * The project's own fields change when the user edits them, so a read per visit
 * is enough. Its chat rows move while the rail is open, and that list follows
 * through the shared chat list's own read.
 */
export function useProjectHeader(projectId: string | null): {
  project: ProjectHeaderInfo | null;
  error: string | null;
  /** Re-reads the project; the settings sheet calls it after a save. */
  reload: () => void;
} {
  const [project, setProject] = useState<ProjectHeaderInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(() => {
    if (!projectId) return;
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
          isOwner: body.project.isOwner !== false,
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

  useEffect(() => reload(), [reload]);

  return { project, error, reload };
}
