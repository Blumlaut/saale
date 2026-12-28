"use client";

import { useEffect, type RefObject } from "react";
import type { Terminal } from "@xterm/xterm";
import { terminalTheme } from "./terminal-theme";

/** How much a session may print before the oldest lines go. */
export const TERMINAL_SCROLLBACK_LINES = 5000;
export const TERMINAL_FONT_SIZE_PX = 11;
export const TERMINAL_LINE_HEIGHT = 1.35;
/** A panel drag resizes in steps; the server is told once the drag settles. */
export const TERMINAL_FIT_DEBOUNCE_MS = 150;

/**
 * Paint a terminal from the surface it sits on, for the current mode.
 *
 * Runs again when the mode flips, and on the mount that follows the terminal's
 * creation, since a fresh terminal has no colours of its own.
 */
export function useTerminalTheme(
  surfaceRef: RefObject<HTMLDivElement | null>,
  terminalRef: RefObject<Terminal | null>,
  mode: string,
): void {
  useEffect(() => {
    const surface = surfaceRef.current;
    const terminal = terminalRef.current;
    if (!surface || !terminal) return;
    terminal.options.theme = terminalTheme(getComputedStyle(surface), mode === "dark");
  }, [surfaceRef, terminalRef, mode]);
}
