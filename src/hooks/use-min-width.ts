"use client";

import { useEffect, useState } from "react";

/**
 * Whether the window is at least this wide.
 *
 * Layouts that reserve room for a panel a Tailwind breakpoint can hide need the
 * same answer in JS, or they give away space to a column nobody can see.
 */
export function useMinWidth(px: number): boolean {
  const [wide, setWide] = useState(() =>
    typeof window === "undefined" ? false : window.innerWidth >= px,
  );

  useEffect(() => {
    const media = window.matchMedia(`(min-width: ${px}px)`);
    const onChange = () => setWide(window.innerWidth >= px);
    onChange();
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [px]);

  return wide;
}
