"use client";

/**
 * A pill over a DOM text selection inside a scrollable container.
 *
 * The container is the scroller and the pill its sibling, so the position is
 * the container's visible viewport and scrolling can hide the pill until the
 * next selection.
 */

import { useCallback, useEffect, useState, type RefObject } from "react";
import { SelectionChip, type SelectionAnchor, type SelectionChipConfig } from "./selection-chip";

interface SelectionState {
  text: string;
  anchor: SelectionAnchor;
}

export function DomSelectionChip({
  containerRef,
  chip,
  accepts,
  shortcut,
  version = 0,
  onSelect,
}: {
  containerRef: RefObject<HTMLElement | null>;
  chip: SelectionChipConfig;
  /** Extra rule a selection must pass, e.g. only inside a quoteable bubble. */
  accepts?: (range: Range) => boolean;
  /** ⌘/Ctrl+Shift+<key>, while a selection is on screen. */
  shortcut?: string;
  /** Changes when the content re-renders under a live selection. */
  version?: number;
  onSelect: (text: string) => void;
}) {
  const [selection, setSelection] = useState<SelectionState | null>(null);
  // Last position a selection produced. While the pill fades out after the
  // selection is cleared it must stay where it was. jumping to the corner
  // during the opacity transition would flash it on screen.
  const [lastAnchor, setLastAnchor] = useState<SelectionAnchor | null>(null);

  const update = useCallback(() => {
    const container = containerRef.current;
    const sel = window.getSelection();
    if (!container || !sel || sel.rangeCount === 0) {
      setSelection(null);
      return;
    }
    const range = sel.getRangeAt(0);
    if (range.collapsed) {
      setSelection(null);
      return;
    }
    const text = sel.toString().trim();
    if (!text) {
      setSelection(null);
      return;
    }
    // Only selections inside the container count, or the captured text would
    // mix file content with the chrome around it.
    if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) {
      setSelection(null);
      return;
    }
    if (accepts && !accepts(range)) {
      setSelection(null);
      return;
    }
    const rect = range.getBoundingClientRect();
    const bounds = container.getBoundingClientRect();
    const anchor: SelectionAnchor = {
      top: rect.top - bounds.top,
      bottom: rect.bottom - bounds.top,
      centerX: rect.left + rect.width / 2 - bounds.left,
      viewportHeight: container.clientHeight,
    };
    setLastAnchor(anchor);
    setSelection({ text, anchor });
  }, [containerRef, accepts]);

  // Fires on every drag step, touch selection, and programmatic change.
  useEffect(() => {
    document.addEventListener("selectionchange", update);
    const container = containerRef.current;
    // Scrolling desyncs the stored position from the selection. hide and
    // let the next selection bring the pill back.
    const onScroll = () => setSelection(null);
    container?.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      document.removeEventListener("selectionchange", update);
      container?.removeEventListener("scroll", onScroll);
    };
  }, [containerRef, update]);

  // Re-check after the content re-renders: a live selection gets repositioned,
  // a collapsed one hides the pill.
  useEffect(() => {
    update();
  }, [version, update]);

  const select = useCallback(() => {
    if (!selection) return;
    onSelect(selection.text);
  }, [selection, onSelect]);

  useEffect(() => {
    if (!shortcut) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!selection) return;
      if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.key.toLowerCase() !== shortcut) return;
      e.preventDefault();
      select();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selection, select, shortcut]);

  return (
    <SelectionChip
      anchor={selection?.anchor ?? lastAnchor}
      visible={selection !== null}
      chip={chip}
      onClick={select}
    />
  );
}
