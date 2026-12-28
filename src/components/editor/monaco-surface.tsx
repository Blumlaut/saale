"use client";

/**
 * What both Monaco surfaces share: the font, the sync from the app's colour mode
 * to the editor's theme, and the box with the overlay that covers it while the
 * host boots.
 */

import { useEffect, type RefObject } from "react";
import { Loader2 } from "lucide-react";
import { initMonaco } from "@/lib/editor/monaco";
import type { ColorMode } from "@/lib/theme";

export const MONACO_FONT = "Geist Mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

/** Keep the editor's colours in step with the app's colour mode. */
export function useMonacoTheme(mode: ColorMode) {
  useEffect(() => {
    void initMonaco().then((m) => m.editor.setTheme(mode === "dark" ? "vs-dark" : "vs"));
  }, [mode]);
}

/** The box a Monaco editor mounts into, covered until it has painted. */
export function MonacoSurface({
  containerRef,
  ready,
  label,
}: {
  containerRef: RefObject<HTMLDivElement | null>;
  ready: boolean;
  label: string;
}) {
  return (
    <div className="relative h-full w-full">
      <div ref={containerRef} className="h-full w-full" />
      {!ready && (
        <div className="text-muted-foreground absolute inset-0 flex items-center justify-center gap-2 text-xs">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          {label}
        </div>
      )}
    </div>
  );
}
