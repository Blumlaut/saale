"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { useRichBlockTheme, type RichBlockTheme } from "./rich-block-theme";

export interface RichBlockContext {
  source: string;
  theme: RichBlockTheme;
  /** True once this draw has been superseded or unmounted. */
  isCancelled: () => boolean;
}

/** Draws a fence into the container, returning the cleanup for what it mounted. */
export type RichBlockDraw = (
  element: HTMLDivElement,
  context: RichBlockContext,
) => Promise<(() => void) | void>;

export interface RichBlockState {
  containerRef: RefObject<HTMLDivElement | null>;
  /** This source failed on this instance, so it falls back to its code block. */
  failed: boolean;
}

/**
 * Shared lifecycle for a rich fence: the container it draws into, the palette
 * it paints with, and the source that failed.
 */
export function useRichBlock(source: string, label: string, draw: RichBlockDraw): RichBlockState {
  const theme = useRichBlockTheme();
  const containerRef = useRef<HTMLDivElement>(null);
  /** The source that failed, so the next fence on this instance still draws. */
  const [failedSource, setFailedSource] = useState<string | null>(null);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;

    let cancelled = false;
    let cleanup: (() => void) | undefined;

    void (async () => {
      try {
        const result = await draw(element, { source, theme, isCancelled: () => cancelled });
        if (cancelled) {
          result?.();
          return;
        }
        cleanup = result ?? undefined;
      } catch (err) {
        console.error(`Failed to render a ${label}:`, err);
        if (!cancelled) setFailedSource(source);
      }
    })();

    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, [source, theme, label, draw]);

  return { containerRef, failed: failedSource === source };
}
