"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/** Hover closes after this, so the pointer can cross the gap into the card. */
const CLOSE_DELAY_MS = 150;

export interface HoverPopover {
  open: boolean;
  setOpen: (open: boolean) => void;
  /** Hold the card open while the pointer is inside it. */
  cancelClose: () => void;
  /** Close the card once the pointer has had time to reach it. */
  scheduleClose: () => void;
}

/**
 * Open state for a card that opens on hover and on tap, then closes a moment
 * after the pointer leaves so it can cross the gap into the card.
 */
export function useHoverPopover(): HoverPopover {
  const [open, setOpen] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelClose = useCallback(() => {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  }, []);

  const scheduleClose = useCallback(() => {
    cancelClose();
    closeTimer.current = setTimeout(() => setOpen(false), CLOSE_DELAY_MS);
  }, [cancelClose]);

  useEffect(() => cancelClose, [cancelClose]);

  return { open, setOpen, cancelClose, scheduleClose };
}
