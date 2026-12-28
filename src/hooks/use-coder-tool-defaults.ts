"use client";

import { useEffect, useState } from "react";
import { fetchJson } from "@/lib/http";
import { sparseToolConfig, type ToolConfigLayer } from "@/lib/pi/tool-config";

/** The account's "Projects" tool defaults, which a project's switches override. */
export function useCoderToolDefaults(enabled = true): ToolConfigLayer {
  const [defaults, setDefaults] = useState<ToolConfigLayer>({});

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    fetchJson<{ settings?: { coderToolConfig?: unknown } }>("/api/settings")
      .then((body) => {
        if (!cancelled) setDefaults(sparseToolConfig(body.settings?.coderToolConfig));
      })
      .catch((err: unknown) => {
        console.error("Failed to load the coder tool defaults:", err);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  return defaults;
}
