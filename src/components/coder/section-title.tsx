import { cn } from "@/lib/utils";

/**
 * A section's name inside a pane, with an optional note beside it.
 *
 * `className` pads the row for a pane whose sections sit flush against the
 * edge; `noteClassName` decides where the note sits and how it is set.
 */
export function SectionTitle({
  label,
  note,
  className,
  noteClassName,
}: {
  label: string;
  note?: string | null;
  className?: string;
  noteClassName?: string;
}) {
  return (
    <div className={cn("flex items-center gap-2", className)}>
      <span className="console-label text-muted-foreground">{label}</span>
      {note ? (
        <span className={cn("text-muted-foreground text-[10px]", noteClassName)}>{note}</span>
      ) : null}
    </div>
  );
}
