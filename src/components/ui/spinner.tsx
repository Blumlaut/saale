import { cn } from "@/lib/utils";

/**
 * The one busy indicator: anything still running wears this.
 *
 * A full ring behind a bright arc, so the outline stays put while the arc
 * turns. A bare arc changes its ink box once per revolution, which reads
 * as wobbling at phone sizes.
 */
export function Spinner({
  className,
  label = "Loading",
}: {
  className?: string;
  /** What is running, for screen readers. */
  label?: string;
}) {
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox="0 0 24 24"
      fill="none"
      className={cn("h-3.5 w-3.5 shrink-0 animate-spin", className)}
    >
      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2" />
      <circle
        cx="12"
        cy="12"
        r="10"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeDasharray="38 25"
        transform="rotate(-90 12 12)"
      />
    </svg>
  );
}
