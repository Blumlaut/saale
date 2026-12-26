"use client";

import { useCallback, useEffect, useState } from "react";
import { fetchJson, patchJson } from "@/lib/http";
import { broadcastChatsChanged } from "@/lib/chat/session-events";
import { useChatsChanged } from "@/hooks/use-chats-changed";
import { isCategoryEnabled, type ToolCategoryKey, type ToolConfig } from "@/lib/pi/tool-categories";

interface SessionToolsResponse {
  session: { toolConfig?: ToolConfig | null };
}

/**
 * The tool switches of one chat, read from the server so the panel shows what
 * the chat runs with: its own switches over its project's over its account's
 * defaults.
 */
export function useChatToolConfig(sessionId: string | null): {
  toolConfig: ToolConfig | null;
  toggleTool: (key: ToolCategoryKey) => void;
} {
  const [toolConfig, setToolConfig] = useState<ToolConfig | null>(null);

  const load = useCallback(() => {
    if (!sessionId) {
      setToolConfig(null);
      return Promise.resolve();
    }
    return fetchJson<SessionToolsResponse>(`/api/chat/sessions/${encodeURIComponent(sessionId)}`)
      .then((body) => setToolConfig(body.session.toolConfig ?? null))
      .catch((err: unknown) => {
        console.error(`Failed to load the tools of chat ${sessionId}:`, err);
      });
  }, [sessionId]);

  useEffect(() => {
    setToolConfig(null);
    void load();
  }, [load]);

  useChatsChanged(() => {
    void load();
  });

  const toggleTool = useCallback(
    (key: ToolCategoryKey) => {
      if (!sessionId || !toolConfig) return;
      const previous = toolConfig;
      const value = !isCategoryEnabled(toolConfig, key);
      setToolConfig({ ...toolConfig, [key]: value });
      patchJson(`/api/chat/sessions/${encodeURIComponent(sessionId)}`, {
        toolConfig: { [key]: value },
      })
        .then(() => broadcastChatsChanged())
        .catch((err: unknown) => {
          console.error(`Failed to save the ${key} tool of chat ${sessionId}:`, err);
          setToolConfig(previous);
        });
    },
    [sessionId, toolConfig],
  );

  return { toolConfig, toggleTool };
}
