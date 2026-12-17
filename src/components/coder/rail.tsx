"use client";

import Link from "next/link";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * One rail row: a dense, tappable line with an icon, a name and a trailing note.
 *
 * A row's menu sits beside the line, since a menu in a link is a button in a
 * button. Shared by the documents rail and the GitHub rail, so the two
 * sidebars read as one column kind.
 */
export function RailRow({
  icon,
  name,
  note,
  active,
  unread,
  onClick,
  href,
  actions,
}: {
  icon: React.ReactNode;
  name: string;
  note?: string;
  active?: boolean;
  /** Activity since the user last had this row's chat on screen. */
  unread?: boolean;
  onClick?: () => void;
  href?: string;
  actions?: React.ReactNode;
}) {
  const className = cn(
    "group flex min-h-7 w-full items-center gap-1 rounded-md transition-colors duration-150",
    active ? "bg-accent text-foreground font-medium" : "hover:bg-accent/60",
  );
  // The menu's own padding is the row's, so the two line up at the right edge.
  const lineClass = cn(
    "flex min-w-0 flex-1 items-center gap-2 rounded-md py-1 text-left text-xs",
    actions ? "pl-2" : "px-2",
  );
  const body = (
    <>
      <span className="text-muted-foreground flex h-3.5 w-3.5 shrink-0 items-center justify-center">
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{name}</span>
      {unread ? (
        <span
          role="img"
          aria-label="Unread"
          title="Unread"
          className="bg-primary inline-block size-1.5 shrink-0 rounded-full"
        />
      ) : null}
      {note ? (
        <span className="text-muted-foreground shrink-0 text-[10px] tabular-nums">{note}</span>
      ) : null}
    </>
  );

  return (
    <div className={className}>
      {href ? (
        <Link href={href} className={lineClass}>
          {body}
        </Link>
      ) : (
        <button type="button" onClick={onClick} className={lineClass}>
          {body}
        </button>
      )}
      {actions}
    </div>
  );
}

/** A group's heading, with the one action that belongs to that group. */
export function GroupHeading({
  label,
  count,
  action,
}: {
  label: string;
  count?: number;
  action?: { label: string; onClick: () => void };
}) {
  return (
    <div className="flex items-center gap-1.5 px-2 pt-3 pb-1">
      <span className="console-label text-muted-foreground">{label}</span>
      {count !== undefined ? (
        <span className="text-muted-foreground text-[10px] tabular-nums">{count}</span>
      ) : null}
      <div className="flex-1" />
      {action ? (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={action.label}
          title={action.label}
          onClick={action.onClick}
        >
          <Plus className="h-3.5 w-3.5" />
        </Button>
      ) : null}
    </div>
  );
}
