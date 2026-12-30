"use client";

import { useEffect, useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * Grows its children from nothing over 200ms, pushing what sits below
 * down gradually instead of letting it snap to a new place.
 *
 * A refresh that brings a new row above Scripts and History uses this, so
 * the sections below glide with the insertion instead of jumping.
 */
export function HeightReveal({ children, className }: { children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    setOpen(true);
  }, []);

  return (
    <div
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
