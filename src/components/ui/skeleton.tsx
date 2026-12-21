import { cn } from "@/lib/utils";

/** A placeholder block for content that is still being read. */
function Skeleton({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      aria-hidden
      className={cn("bg-foreground/15 animate-pulse rounded-xl", className)}
      {...props}
    />
  );
}

/**
 * A loading region: a screen reader hears `label`, and the bars inside stay
 * decoration. Views build their own shape from `Skeleton`, `SkeletonText` and
 * `SkeletonRows`.
 */
function SkeletonRegion({
  label,
  className,
  children,
}: {
  label: string;
  className?: string | undefined;
  children: React.ReactNode;
}) {
  return (
    <div role="status" aria-label={label} className={className}>
      {children}
    </div>
  );
}

const TEXT_LINES = ["w-full", "w-11/12", "w-4/5", "w-2/3", "w-3/4", "w-1/2"] as const;
const ROW_TITLES = ["w-3/4", "w-2/3", "w-5/6", "w-1/2", "w-7/12"] as const;
const ROW_DETAILS = ["w-1/2", "w-2/5", "w-3/5", "w-1/3", "w-5/12"] as const;

/** Lines of body text while it loads; the last one ends short like a real paragraph. */
function SkeletonText({
  lines = 3,
  className,
  lineClassName,
}: {
  lines?: number;
  className?: string | undefined;
  lineClassName?: string | undefined;
}) {
  return (
    <div aria-hidden className={cn("flex flex-col gap-2", className)}>
      {Array.from({ length: lines }).map((_, index) => (
        <Skeleton
          key={index}
          className={cn(
            "h-2.5 rounded-md",
            index === lines - 1 ? "w-1/2" : TEXT_LINES[index % TEXT_LINES.length],
            lineClassName,
          )}
        />
      ))}
    </div>
  );
}

/** One row of a list: a leading mark, a title and detail lines, an optional trailing value. */
function SkeletonRow({
  leading = "icon",
  lines = 2,
  trailing = false,
  index = 0,
  className,
}: {
  leading?: "icon" | "avatar" | "none";
  lines?: number;
  trailing?: boolean;
  /** Varies the widths down a list so the rows do not read as one block. */
  index?: number;
  className?: string | undefined;
}) {
  return (
    <div aria-hidden className={cn("flex items-start gap-2 px-2 py-2", className)}>
      {leading === "icon" ? <Skeleton className="mt-0.5 h-3.5 w-3.5 shrink-0 rounded-md" /> : null}
      {leading === "avatar" ? <Skeleton className="h-8 w-8 shrink-0 rounded-full" /> : null}
      <div className="min-w-0 flex-1 space-y-1.5">
        <Skeleton className={cn("h-3 rounded-md", ROW_TITLES[index % ROW_TITLES.length])} />
        {lines > 1 ? (
          <Skeleton className={cn("h-2.5 rounded-md", ROW_DETAILS[index % ROW_DETAILS.length])} />
        ) : null}
        {lines > 2 ? <Skeleton className="h-2.5 w-2/3 rounded-md" /> : null}
      </div>
      {trailing ? <Skeleton className="mt-0.5 h-3 w-10 shrink-0 rounded-md" /> : null}
    </div>
  );
}

/** A list while its read is in flight. */
function SkeletonRows({
  label,
  rows = 6,
  leading = "icon",
  lines = 2,
  trailing = false,
  className,
  rowClassName,
}: {
  label: string;
  rows?: number;
  leading?: "icon" | "avatar" | "none";
  lines?: number;
  trailing?: boolean;
  className?: string | undefined;
  rowClassName?: string | undefined;
}) {
  return (
    <SkeletonRegion label={label} className={cn("flex flex-col", className)}>
      {Array.from({ length: rows }).map((_, index) => (
        <SkeletonRow
          key={index}
          index={index}
          leading={leading}
          lines={lines}
          trailing={trailing}
          className={rowClassName}
        />
      ))}
    </SkeletonRegion>
  );
}

export { Skeleton, SkeletonRegion, SkeletonRow, SkeletonRows, SkeletonText };
