"use client";

import { useCallback, useEffect, useState } from "react";
import { fetchJson } from "@/lib/http";
import type { PluginToolInfo } from "@/types/shared";

/**
 * The tools the installed plugins register, for the Tools settings.
 *
 * Plugin tools change when an admin installs, updates or removes one, and
 * nothing broadcasts that, so this re-reads on mount like the rest of the
 * settings page does.
 */
export function usePluginTools() {
  const [tools, setTools] = useState<PluginToolInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    return fetchJson<{ tools: PluginToolInfo[] }>("/api/plugins/tools")
      .then((body) => {
        setTools(body.tools);
        setError(null);
      })
      .catch((err: unknown) => {
        console.error("Failed to load plugin tools:", err);
        setError(err instanceof Error ? err.message : "Failed to load plugin tools");
      });
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return { tools, error };
}
