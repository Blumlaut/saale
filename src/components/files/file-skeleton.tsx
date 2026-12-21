import { Skeleton, SkeletonRegion } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

const CODE_LINES = ["w-3/4", "w-1/2", "w-5/6", "w-2/3", "w-1/3", "w-4/5", "w-3/5", "w-1/2"];

/** A file or document whose text is still on its way. */
export function FileSkeleton({
  label = "Reading the file",
  variant = "code",
  className,
}: {
  label?: string | undefined;
  /** Code lines carry a line-number gutter; a preview reads like prose. */
  variant?: "code" | "preview" | undefined;
  className?: string | undefined;
}) {
  return (
    <SkeletonRegion
      label={label}
      className={cn(
        "flex h-full w-full flex-col gap-2 p-3",
        variant === "preview" && "p-4",
        className,
      )}
    >
      {Array.from({ length: 11 }).map((_, index) => (
        <div key={index} className="flex items-center gap-2">
          {variant === "code" ? <Skeleton className="h-2.5 w-5 shrink-0 rounded-md" /> : null}
          <Skeleton
            className={cn(
              "h-2.5 rounded-md",
              variant === "preview" && index === 0
                ? "h-4 w-1/2"
                : CODE_LINES[index % CODE_LINES.length],
            )}
          />
        </div>
      ))}
    </SkeletonRegion>
  );
}
