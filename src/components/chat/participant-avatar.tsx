"use client";

import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import type { ChatParticipant } from "@/lib/cowork/types";
import { cn } from "@/lib/utils";

/** The initials shown for an account with no picture. */
function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = parts[0]?.[0] ?? "";
  const last = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : "";
  return `${first}${last}`.toUpperCase();
}

/** Another account in a chat: their picture, or their initials. */
export function ParticipantAvatar({
  participant,
  className,
  fallbackClassName,
}: {
  participant: ChatParticipant;
  className?: string;
  fallbackClassName?: string;
}) {
  return (
    <Avatar aria-hidden="true" className={cn("size-5", className)}>
      {participant.image ? <AvatarImage src={participant.image} alt="" /> : null}
      <AvatarFallback
        aria-hidden="true"
        className={cn("text-[10px] font-medium", fallbackClassName)}
      >
        {initialsOf(participant.name)}
      </AvatarFallback>
    </Avatar>
  );
}

/**
 * The people who posted in a chat, as overlapping circles with a count for
 * anyone past the cap.
 */
export function ParticipantAvatarStack({
  participants,
  max = 3,
  className,
}: {
  participants: readonly ChatParticipant[];
  max?: number;
  className?: string;
}) {
  if (participants.length === 0) return null;
  const shown = participants.slice(0, max);
  const names = participants.map((participant) => participant.name).join(", ");
  const extra = participants.length - shown.length;

  return (
    <span
      role="img"
      title={names}
      aria-label={`Posted in this chat: ${names}`}
      className={cn("flex shrink-0 -space-x-1.5", className)}
    >
      {shown.map((participant) => (
        <ParticipantAvatar
          key={participant.id}
          participant={participant}
          className="ring-background size-4 ring-2"
          fallbackClassName="text-[8px]"
        />
      ))}
      {extra > 0 && (
        <span
          aria-hidden
          className="bg-muted text-muted-foreground ring-background relative flex size-4 shrink-0 items-center justify-center rounded-full text-[8px] font-medium tabular-nums ring-2"
        >
          +{extra}
        </span>
      )}
    </span>
  );
}
