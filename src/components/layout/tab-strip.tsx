"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** How much of the visible strip one control scrolls. */
const SCROLL_STEP = 0.8;

/** Room the active tab keeps from the strip's edge when it scrolls into view. */
const REVEAL_MARGIN_PX = 8;

/** A wheel that reports lines instead of pixels, as a mouse's does. */
const WHEEL_LINE_PX = 16;

/** How close to an edge still counts as the edge. */
const EDGE_TOLERANCE_PX = 1;

/**
 * A row of tabs that scrolls sideways when it is wider than the panel.
 *
 * The scrollbar stays hidden, so the strip brings its own controls: a chevron
 * beside each end that has tabs behind it, the wheel over the row (a mouse only
 * has a vertical one), and the active tab kept in view when the selection moves
 * or the panel narrows.
 */
export function PageTabStrip({ className, children, ...props }: React.ComponentProps<"div">) {
  const rowRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  /** The tab the strip brought into view, and the width it did that at. */
  const revealedRef = useRef<{ tab: HTMLElement; width: number } | null>(null);
  /** A scroll the user drove; the strip leaves it where it is when its controls move. */
  const userScrollRef = useRef(false);
  /** Where the strip itself put the scroll, so its own scroll event is not read as the user's. */
  const ownScrollRef = useRef<number | null>(null);
  const [behind, setBehind] = useState({ left: false, right: false });

  const measure = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const left = scroller.scrollLeft > EDGE_TOLERANCE_PX;
    const right =
      scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - EDGE_TOLERANCE_PX;
    setBehind((current) =>
      current.left === left && current.right === right ? current : { left, right },
    );
  }, []);

  const reveal = useCallback((force: boolean) => {
    const scroller = scrollerRef.current;
    if (!scroller || scroller.clientWidth === 0) return;
    const active = scroller.querySelector<HTMLElement>('[role="tab"][data-active]');
    if (!active) return;
    const seen = revealedRef.current;
    const moved = seen?.tab !== active;
    // A control appearing changes the strip's width, which asks the strip to
    // look again when it placed the scroll itself.
    const settling = seen !== null && seen.width !== scroller.clientWidth && !userScrollRef.current;
    if (!force && !moved && !settling) return;
    revealedRef.current = { tab: active, width: scroller.clientWidth };
    userScrollRef.current = false;
    const before = scroller.scrollLeft;
    const box = scroller.getBoundingClientRect();
    const tab = active.getBoundingClientRect();
    if (tab.left < box.left + REVEAL_MARGIN_PX) {
      scroller.scrollLeft += tab.left - box.left - REVEAL_MARGIN_PX;
    } else if (tab.right > box.right - REVEAL_MARGIN_PX) {
      scroller.scrollLeft += tab.right - box.right + REVEAL_MARGIN_PX;
    }
    if (scroller.scrollLeft !== before) ownScrollRef.current = scroller.scrollLeft;
  }, []);

  const onScroll = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const own = ownScrollRef.current;
    if (own !== null && Math.abs(scroller.scrollLeft - own) <= EDGE_TOLERANCE_PX) {
      ownScrollRef.current = null;
    } else {
      userScrollRef.current = true;
    }
    measure();
  }, [measure]);

  useLayoutEffect(() => {
    reveal(false);
    measure();
  });

  // A panel dragged wider or narrower moves the strip's edge, not its controls.
  useEffect(() => {
    const row = rowRef.current;
    if (!row || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      reveal(true);
      measure();
    });
    observer.observe(row);
    return () => observer.disconnect();
  }, [measure, reveal]);

  // A mouse has no sideways wheel, so the vertical one scrolls the row.
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || scroller.scrollWidth <= scroller.clientWidth) return;
      const delta =
        Math.abs(event.deltaX) > Math.abs(event.deltaY)
          ? event.deltaX
          : event.deltaY * (event.deltaMode === 1 ? WHEEL_LINE_PX : 1);
      if (delta === 0) return;
      const before = scroller.scrollLeft;
      scroller.scrollLeft += delta;
      if (scroller.scrollLeft === before) return;
      userScrollRef.current = true;
      event.preventDefault();
    };
    scroller.addEventListener("wheel", onWheel, { passive: false });
    return () => scroller.removeEventListener("wheel", onWheel);
  }, []);

  const scrollByPage = (direction: 1 | -1) => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    userScrollRef.current = true;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    scroller.scrollBy({
      left: direction * scroller.clientWidth * SCROLL_STEP,
      behavior: reduce ? "auto" : "smooth",
    });
  };

  return (
    <div ref={rowRef} data-slot="tab-strip" className="flex min-w-0 flex-1 items-center gap-0.5">
      {behind.left ? <ScrollControl side="left" onClick={() => scrollByPage(-1)} /> : null}
      <div
        ref={scrollerRef}
        onScroll={onScroll}
        className={cn(
          "no-scrollbar min-w-0 flex-1 overflow-x-auto overscroll-x-contain",
          className,
        )}
        {...props}
      >
        {children}
      </div>
      {behind.right ? <ScrollControl side="right" onClick={() => scrollByPage(1)} /> : null}
    </div>
  );
}

/** One chevron beside the tabs it scrolls into view. */
function ScrollControl({ side, onClick }: { side: "left" | "right"; onClick: () => void }) {
  const Icon = side === "left" ? ChevronLeft : ChevronRight;
  const label = `Scroll the tabs ${side}`;
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      aria-label={label}
      title={label}
      className="text-muted-foreground shrink-0"
      onClick={onClick}
    >
      <Icon className="size-3.5" />
    </Button>
  );
}
