"use client";

import { useMemo } from "react";
import { useColorMode } from "@/hooks/use-color-mode";
import type { ColorMode } from "@/lib/theme";

/**
 * The console colours a chart or diagram paints itself with. Both read them off
 * the page instead of hardcoding a palette, so the one surface keeps the
 * message bubble's look in either mode.
 */
export interface RichBlockTheme {
  /** The palette the tokens were read in. */
  mode: ColorMode;
  fontFamily: string;
  foreground: string;
  mutedForeground: string;
  border: string;
  /** The card surface, for a shape that has to stand off the message bubble. */
  surface: string;
  /** `--chart-1` … `--chart-5`, the categorical range. */
  palette: string[];
}

/** A token the stylesheet has not painted (a test, a prerender) still has to render. */
const FALLBACK_COLOR = "currentColor";
const FALLBACK_FONT_FAMILY = "system-ui, sans-serif";
const PALETTE_SIZE = 5;

/** The console's colours for a chart or diagram, re-read when the palette changes. */
export function useRichBlockTheme(): RichBlockTheme {
  const mode = useColorMode();
  return useMemo(() => readTheme(mode), [mode]);
}

function readTheme(mode: ColorMode): RichBlockTheme {
  // A server render has no computed style, so the fallbacks above carry it.
  const root = typeof document === "undefined" ? null : document.body || document.documentElement;
  const style = root ? getComputedStyle(root) : null;
  const color = (name: string) => style?.getPropertyValue(name).trim() || FALLBACK_COLOR;

  return {
    mode,
    fontFamily: style?.fontFamily.trim() || FALLBACK_FONT_FAMILY,
    foreground: color("--foreground"),
    mutedForeground: color("--muted-foreground"),
    border: color("--border"),
    surface: color("--card"),
    palette: Array.from({ length: PALETTE_SIZE }, (_, index) => color(`--chart-${index + 1}`)),
  };
}
