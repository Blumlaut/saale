"use client";

/**
 * The pill that floats above a marked selection: its placement and its look.
 * The host decides what the pill does and when it is on screen.
 */

import type { ReactNode } from "react";
import { MessageCircleQuestion, TextQuote } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Where a selection sits inside its container's visible viewport. */
export interface SelectionAnchor {
  /** Relative to the container's visible viewport, so a scrolled box keeps
      the pill beside its selection. */
  top: number;
  bottom: number;
  centerX: number;
  /** The container's visible height, to clamp the placement on screen. */
  viewportHeight: number;
}

/** What a pill says, and the slot its tests find it by. */
export interface SelectionChipConfig {
  slot: string;
  icon: ReactNode;
  label: string;
  ariaLabel: string;
  title: string;
}

export const ASK_SELECTION_CHIP: SelectionChipConfig = {
  slot: "selection-ask-chip",
  icon: <MessageCircleQuestion className="h-3 w-3" />,
  label: "Ask",
  ariaLabel: "Ask about this selection",
  title: "Ask about this selection",
};

export const QUOTE_SELECTION_CHIP: SelectionChipConfig = {
  slot: "selection-quote-chip",
  icon: <TextQuote className="h-3 w-3" />,
  label: "Quote",
  ariaLabel: "Quote selection into your reply",
  title: "Quote selection (⌘/Ctrl+Shift+Q)",
};

const GAP = 6;
// Button height (size="xs" → h-6): decides above- vs. below-placement.
const BUTTON_HEIGHT = 24;
// Approximate half-width of the pill, used to clamp the center X so it never
// hangs off the container edge.
const HALF_WIDTH = 44;

export function SelectionChip({
  anchor,
  visible,
  chip,
  onClick,
}: {
  /** The last position a selection produced, so the fade-out stays in place. */
  anchor: SelectionAnchor | null;
  visible: boolean;
  chip: SelectionChipConfig;
  onClick: () => void;
}) {
  const placeAbove = anchor !== null && anchor.top - GAP - BUTTON_HEIGHT >= 4;
  let top =
    anchor === null ? 0 : placeAbove ? anchor.top - GAP - BUTTON_HEIGHT : anchor.bottom + GAP;
  if (anchor !== null && anchor.viewportHeight > BUTTON_HEIGHT) {
    top = Math.min(Math.max(top, 0), anchor.viewportHeight - BUTTON_HEIGHT);
  }

  return (
    // The pill is the overlay surface (popover fill, 1px border, elevation)
    // so it reads against whatever is behind it.
    <div
      data-slot={chip.slot}
      aria-hidden={visible ? undefined : true}
      className={cn(
        "bg-popover border-input absolute z-10 -translate-x-1/2 rounded-[min(var(--radius-md),10px)] border shadow-2xl transition-opacity",
        visible ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0",
      )}
      style={
        anchor
          ? {
              top,
              left: `clamp(${HALF_WIDTH}px, ${anchor.centerX}px, calc(100% - ${HALF_WIDTH}px))`,
            }
          : { top: 0, left: 0 }
      }
    >
      <Button
        type="button"
        size="xs"
        variant="ghost"
        aria-label={chip.ariaLabel}
        tabIndex={visible ? 0 : -1}
        title={chip.title}
        // Keep focus on the selection so onClick can still read it.
        onMouseDown={(e) => e.preventDefault()}
        onClick={onClick}
        className="whitespace-nowrap"
      >
        {chip.icon}
        {chip.label}
      </Button>
    </div>
  );
}
