"use client";

import { useCallback, useEffect, useState } from "react";
import { fetchJson, patchJson } from "@/lib/http";
import { resolveCoderToolConfig } from "@/lib/pi/coder-tools";
import type { ToolCategoryKey, ToolConfig } from "@/lib/pi/tool-categories";

interface ProjectToolsResponse {
  project: { toolConfig?: Partial<Record<ToolCategoryKey, boolean>> | null };
}

/**
 * The project's tool switches, read once and written as they flip.
 *
 * A coder chat runs with the project layer under its own choices, so a flip
 * here is what the chat obeys. The settings sheet keeps its own copy while the
 * form is open and re-reads when it next opens.
 */
export function useProjectToolConfig(projectId: string | null): {
  toolConfig: ToolConfig | null;
  toggleTool: (key: ToolCategoryKey) => void;
} {
  const [tools, setTools] = useState<Partial<Record<ToolCategoryKey, boolean>>>({});
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!projectId) {
      setLoaded(false);
      return;
    }
    let cancelled = false;
    setLoaded(false);
    fetchJson<ProjectToolsResponse>(`/api/coder/projects/${encodeURIComponent(projectId)}`)
      .then((body) => {
        if (cancelled) return;
        setTools(body.project.toolConfig ?? {});
        setLoaded(true);
      })
      .catch((err: unknown) => {
        console.error(`Failed to load the tools of ${projectId}:`, err);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const toggleTool = useCallback(
    (key: ToolCategoryKey) => {
      const next = { ...tools, [key]: !resolveCoderToolConfig(null, tools)[key] };
      setTools(next);
      if (!projectId) return;
      patchJson(`/api/coder/projects/${encodeURIComponent(projectId)}`, { toolConfig: next }).catch(
        (err: unknown) => {
          console.error(`Failed to save the ${key} tool of ${projectId}:`, err);
          setTools(tools);
        },
      );
    },
    [projectId, tools],
  );

  const toolConfig = loaded ? (resolveCoderToolConfig(null, tools) as ToolConfig) : null;
  return { toolConfig, toggleTool };
}
