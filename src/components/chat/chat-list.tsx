"use client";

import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useLongPress } from "@/hooks/use-long-press";
import { ChatErrorMark, type ChatActionError } from "@/components/chat/chat-error-dialog";
import { ParticipantAvatarStack } from "@/components/chat/participant-avatar";
import type { ChatParticipant } from "@/lib/cowork/types";
import { cn } from "@/lib/utils";
import {
  Check,
  CheckSquare,
  MoreVertical,
  Pin,
  PinOff,
  Trash2,
  Bot,
  Archive,
  ArchiveRestore,
} from "lucide-react";

/**
 * One row of a chat list, shared by the chat sidebar and the coder panel.
 *
 * The two lists read different endpoints and add their own extras (a watcher
 * badge, a worktree branch, a message count), but a row opens, pins, selects
 * and deletes the same way in both, so that is written once here.
 */

/** Picking several chats at once. A list without it leaves this out. */
export interface ChatRowSelection {
  selecting: boolean;
  selected: boolean;
  toggle: () => void;
  start: () => void;
}

export interface ChatListRowProps {
  title: string;
  /** Second line: age, message count, branch, whatever this list shows. */
  subtitle: ReactNode;
  /** Icons and badges after the title: a spinner, a fork mark, a bot tag. */
  accessories?: ReactNode;
  /** Other accounts posting in this chat. Listed in the row's title, so a shared chat reads as one. */
  participants?: readonly ChatParticipant[] | undefined;
  active?: boolean;
  pinned?: boolean;
  /** Activity since the user last had the chat on screen: a dot before the title. */
  unread?: boolean;
  /**
   * What the server is doing to this chat. The row dims and goes nowhere until
   * it is gone, and the row menu's icon becomes the spinner that says so.
   */
  busy?: "delete" | "archive" | null;
  /** Why the last delete or archive of this chat stopped, which the row marks in red. */
  error?: ChatActionError | null;
  onShowError?: () => void;
  selection?: ChatRowSelection;
  onTogglePin?: () => void;
  /** Put the chat away. A list that shows archived rows offers `onUnarchive` instead. */
  onArchive?: () => void;
  /** Bring an archived chat back. Left out where a chat cannot come back. */
  onUnarchive?: () => void;
  /** Left out when the viewer may not delete this chat. */
  onDelete?: (() => void) | undefined;
  /** The child chats under this one, when it has any to remove. */
  subagents?: ChatSubagentAction | undefined;
  /** The chat's page. The row is a link, so the browser opens it as one. */
  href: string;
}

/** The child chats a row can remove in one go. */
export interface ChatSubagentAction {
  count: number;
  onDelete: () => void;
}

export function ChatListRow({
  title,
  subtitle,
  accessories,
  participants = [],
  active = false,
  pinned = false,
  unread = false,
  busy = null,
  error = null,
  onShowError,
  selection,
  onTogglePin,
  onArchive,
  onUnarchive,
  onDelete,
  subagents,
  href,
}: ChatListRowProps) {
  // Holding a row is the touch way into a selection; ctrl/⌘-click is the pointer
  // way, and the row menu offers a labelled path for anyone who finds neither.
  const hold = useLongPress(() => {
    if (!selection) return;
    if (selection.selecting) selection.toggle();
    else selection.start();
  });

  const handleActivate = (event: ReactMouseEvent<HTMLElement>) => {
    // The hold already acted on this gesture. the browser's click follows it,
    // and on a link that click would open the chat.
    if (hold.consumeLongPress()) {
      event.preventDefault();
      return;
    }
    if (selection && (selection.selecting || event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      selection.toggle();
    }
  };

  const targetClassName = cn(
    "flex min-w-0 flex-1 items-center text-left",
    selection?.selecting ? "gap-2 px-1.5" : "pl-3",
  );

  // One target per row: while picking, the whole surface toggles, so a tap that
  // lands beside the box, or on the row's padding, still counts.
  const content = (
    <>
      {selection?.selecting && (
        <span
          aria-hidden
          data-slot="selection-indicator"
          className={cn(
            "border-input flex size-4 shrink-0 items-center justify-center rounded-sm border transition-colors",
            selection.selected && "border-primary bg-primary text-primary-foreground",
          )}
        >
          {selection.selected && <Check className="size-3.5" strokeWidth={3} />}
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col py-2">
        <span className="flex items-center gap-1.5">
          {unread && (
            <span
              role="img"
              aria-label="Unread"
              title="Unread"
              className="bg-primary inline-block size-1.5 shrink-0 rounded-full"
            />
          )}
          <span className="truncate font-medium">{title}</span>
          <ParticipantAvatarStack participants={participants} />
          {accessories}
          {pinned && <Pin className="text-muted-foreground h-3 w-3 shrink-0" />}
        </span>
        <span className="text-muted-foreground flex min-w-0 items-center gap-2 truncate text-xs">
          {subtitle}
        </span>
      </span>
    </>
  );

  return (
    <div
      data-slot="session-row"
      aria-busy={busy ? true : undefined}
      className={cn(
        "group relative flex items-center gap-1 rounded-lg text-sm transition-colors duration-150 select-none",
        !selection?.selecting && "pr-1",
        busy
          ? "pointer-events-none opacity-60"
          : selection?.selected
            ? "bg-primary/10"
            : active
              ? "bg-accent/70"
              : "hover:bg-accent/60",
      )}
      onPointerDown={hold.onPointerDown}
      onPointerMove={hold.onPointerMove}
      onPointerUp={hold.onPointerUp}
      onPointerCancel={hold.onPointerCancel}
      onContextMenu={hold.onContextMenu}
    >
      <Link
        href={href}
        className={targetClassName}
        aria-pressed={selection ? selection.selected : undefined}
        onClick={handleActivate}
      >
        {content}
      </Link>
      {/* A chat whose delete or archive stopped says so, outside the row's link
          so the mark is its own target. */}
      {error && !busy && <ChatErrorMark error={error} onClick={() => onShowError?.()} />}
      {/* Delete lives behind the row menu: a permanent one-tap delete next to
          every row is too easy to hit while scrolling. */}
      {!selection?.selecting && (
        <ChatRowMenu
          title={title}
          pinned={pinned}
          busy={busy}
          selection={selection}
          onTogglePin={onTogglePin}
          onArchive={onArchive}
          onUnarchive={onUnarchive}
          onDelete={onDelete}
          subagents={subagents}
        />
      )}
    </div>
  );
}

/**
 * A chat row's menu: pin it, pick it, delete it.
 *
 * Every list that draws a chat row offers the same three, so the menu is one
 * component whether the row is the sidebar's two lines or the coder board's one.
 */
export function ChatRowMenu({
  title,
  pinned = false,
  busy = null,
  selection,
  onTogglePin,
  onArchive,
  onUnarchive,
  onDelete,
  deleteLabel = "Delete chat",
  subagents,
}: {
  title: string;
  pinned?: boolean | undefined;
  /** What the server is doing to the chat, which the trigger spells out. */
  busy?: "delete" | "archive" | null;
  selection?: ChatRowSelection | undefined;
  onTogglePin?: (() => void) | undefined;
  onArchive?: (() => void) | undefined;
  onUnarchive?: (() => void) | undefined;
  onDelete?: (() => void) | undefined;
  /** The words of the destructive item. Defaults to "Delete chat". */
  deleteLabel?: string;
  subagents?: ChatSubagentAction | undefined;
}) {
  const hasItems = Boolean(
    onTogglePin || selection || onArchive || onUnarchive || subagents || onDelete,
  );
  if (!hasItems) {
    return busy ? (
      <Button variant="ghost" size="icon-sm" className="shrink-0" disabled aria-label="Busy">
        <Spinner label={busy === "archive" ? "Archiving" : "Deleting"} />
      </Button>
    ) : null;
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={(triggerProps) => (
          <Button
            variant="ghost"
            size="icon-sm"
            className="shrink-0"
            aria-label={`Actions for ${title}`}
            {...triggerProps}
          >
            {busy ? (
              <Spinner label={busy === "archive" ? "Archiving" : "Deleting"} />
            ) : (
              <MoreVertical />
            )}
          </Button>
        )}
      />
      <DropdownMenuContent align="end" className="min-w-40 whitespace-nowrap">
        {onTogglePin && (
          <DropdownMenuItem onClick={onTogglePin}>
            {pinned ? <PinOff /> : <Pin />}
            {pinned ? "Unpin chat" : "Pin chat"}
          </DropdownMenuItem>
        )}
        {selection && (
          <DropdownMenuItem onClick={selection.start}>
            <CheckSquare />
            Select chat
          </DropdownMenuItem>
        )}
        {onArchive && (
          <DropdownMenuItem disabled={busy !== null} onClick={onArchive}>
            <Archive />
            Archive chat
          </DropdownMenuItem>
        )}
        {onUnarchive && (
          <DropdownMenuItem disabled={busy !== null} onClick={onUnarchive}>
            <ArchiveRestore />
            Unarchive chat
          </DropdownMenuItem>
        )}
        {subagents && (
          <DropdownMenuItem
            variant="destructive"
            disabled={busy !== null}
            onClick={subagents.onDelete}
          >
            <Trash2 />
            Delete {subagents.count} {subagents.count === 1 ? "subagent" : "subagents"}
          </DropdownMenuItem>
        )}
        {onDelete && (
          <DropdownMenuItem variant="destructive" disabled={busy !== null} onClick={onDelete}>
            <Trash2 />
            {deleteLabel}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The pinned chats, stuck above the rest of the list with the divider that
 * separates them. Pinned rows leave the caller's own grouping, so age or a
 * folded card can never bury them again.
 */
export function PinnedChatGroup<T>({
  pinned,
  renderRows,
  hasRest,
  children,
}: {
  pinned: readonly T[];
  /** Draws the group's rows, so separators can follow the group's own order. */
  renderRows: (items: readonly T[]) => ReactNode;
  /** Whether anything follows, which is what the divider separates. */
  hasRest: boolean;
  children: ReactNode;
}) {
  return (
    <>
      {pinned.length > 0 && (
        <>
          <p className="console-label text-muted-foreground px-3 pt-1 pb-0.5">Pinned</p>
          {renderRows(pinned)}
          {hasRest && <div className="border-border/40 my-1 border-t" />}
        </>
      )}
      {children}
    </>
  );
}

/** A watcher fire opened this chat rather than a person. */
export function WatcherChatBadge() {
  return (
    <Badge variant="secondary" className="shrink-0 gap-1 px-1.5 py-0 text-[10px]">
      <Bot className="h-3 w-3" />
      Bot
    </Badge>
  );
}
