"use client";

import { useEffect, useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * Grows its children from nothing over 200ms, pushing what sits below
 * down gradually instead of letting it snap to a new place.
 *
 * A refresh that brings a new row above Scripts and History uses this, so
 * the sections below glide with the insertion instead of jumping.
 *
 * Pass `open` to drive it from outside, for a fold that closes as well as
 * opens. Without it, the children grow in once when the component mounts.
 */
export function HeightReveal({
  children,
  className,
  open: controlledOpen,
}: {
  children: ReactNode;
  className?: string;
  open?: boolean;
}) {
  const [mountedOpen, setMountedOpen] = useState(false);

  useEffect(() => {
    if (controlledOpen !== undefined) return;
    // Two frames, so the folded state paints before the open one lands.
    // A passive effect alone flushes before the next paint, and the
    // transition never gets a starting point to run from.
    let frame = 0;
    const raf = window.requestAnimationFrame(() => {
      frame = window.requestAnimationFrame(() => setMountedOpen(true));
    });
    return () => window.cancelAnimationFrame(frame === 0 ? raf : frame);
  }, [controlledOpen]);

  const open = controlledOpen ?? mountedOpen;

  return (
    <div
      data-slot="height-reveal"
      className={cn(
        "grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none",
        open ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
        className,
      )}
    >
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  );
}
