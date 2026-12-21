"use client";

import { GlassPanel } from "@/components/ui/glass-panel";
import { Skeleton, SkeletonRegion } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { cn } from "@/lib/utils";
import { formatRelativeDate } from "@/lib/format";
import { getTagColor } from "@/lib/email/tags";
import {
  CheckCheck,
  Loader2,
  Mail,
  MailPlus,
  PanelLeft,
  Paperclip,
  RefreshCw,
  Search,
  Star,
  X,
} from "lucide-react";
import type { MailThread } from "@/types/mail";

interface MailThreadListProps {
  threads: MailThread[];
  accounts: Array<{ id: string; email: string }>;
  mailboxLabel: string;
  unified: boolean;
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  selectedKey: string | null;
  search: string;
  onSearchChange: (value: string) => void;
  syncing: boolean;
  /** What the mailbox holds, as the folder pane counted it. */
  totals: { messages: number; unread: number };
  onSelect: (thread: MailThread) => void;
  onToggleStar: (thread: MailThread) => void;
  onLoadMore: () => void;
  onSync: () => void;
  onMarkAllRead: () => void;
  onCompose: () => void;
  onOpenFolders: () => void;
}

/** Who a conversation is with, cut short: "Ada, Bo" or "Ada, Bo +2". */
function participantLabel(thread: MailThread): string {
  const named = thread.participants.map((participant) => participant.name || participant.email);
  if (named.length === 0) return "Unknown sender";
  if (named.length === 1) return named[0] ?? "Unknown sender";
  const rest = named.length > 2 ? ` +${named.length - 2}` : "";
  return `${named.slice(0, 2).join(", ")}${rest}`;
}

export function MailThreadList({
  threads,
  accounts,
  mailboxLabel,
  unified,
  loading,
  loadingMore,
  hasMore,
  selectedKey,
  search,
  onSearchChange,
  syncing,
  totals,
  onSelect,
  onToggleStar,
  onLoadMore,
  onSync,
  onMarkAllRead,
  onCompose,
  onOpenFolders,
}: MailThreadListProps) {
  const accountEmail = (accountId: string) =>
    accounts.find((account) => account.id === accountId)?.email ?? null;

  return (
    <GlassPanel className="flex h-full min-h-0 flex-col overflow-hidden border-0">
      {/* Which mailbox this list belongs to, and what can be done with it */}
      <div className="border-border/30 shrink-0 border-b px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 lg:hidden"
              onClick={onOpenFolders}
              aria-label="Folders"
            >
              <PanelLeft className="h-4 w-4" />
            </Button>
            <div className="min-w-0">
              <h2 className="truncate text-sm font-semibold">{mailboxLabel}</h2>
              <p className="text-muted-foreground text-[10px]">
                {search
                  ? `${threads.length}${hasMore ? "+" : ""} matching`
                  : `${totals.messages} ${totals.messages === 1 ? "message" : "messages"}`}
                {!search && totals.unread > 0 ? ` · ${totals.unread} unread` : ""}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {totals.unread > 0 && (
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8"
                onClick={onMarkAllRead}
                aria-label="Mark all as read"
                title="Mark all as read"
              >
                <CheckCheck className="h-3.5 w-3.5" />
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              onClick={onSync}
              disabled={syncing}
              aria-label="Sync mailbox"
              title="Sync mailbox"
            >
              {syncing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
            </Button>
            <Button
              size="icon"
              className="h-8 w-8"
              onClick={onCompose}
              aria-label="New message"
              title="New message"
            >
              <MailPlus className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>

        <div className="relative mt-2">
          <Search className="text-muted-foreground absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2" />
          <Input
            value={search}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder="Search emails..."
            aria-label="Search emails"
            className="h-8 rounded-lg border-0 bg-transparent pl-9 shadow-none"
          />
          {search && (
            <Button
              variant="ghost"
              size="icon"
              onClick={() => onSearchChange("")}
              className="absolute top-1/2 right-2 h-5 w-5 -translate-y-1/2"
              aria-label="Clear the search"
            >
              <X className="h-3 w-3" />
            </Button>
          )}
        </div>
      </div>

      {/* The conversations themselves */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading ? (
          <SkeletonRegion label="Loading conversations" className="flex flex-col gap-px py-2">
            {Array.from({ length: 6 }).map((_, index) => (
              <div key={index} className="px-4 py-3">
                <div className="flex-1 space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <Skeleton className="h-3 w-24 rounded" />
                    <Skeleton className="h-3 w-12 rounded" />
                  </div>
                  <Skeleton className="h-3 w-3/4 rounded" />
                  <Skeleton className="h-2.5 w-1/2 rounded" />
                </div>
              </div>
            ))}
          </SkeletonRegion>
        ) : threads.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
            <Mail className="text-muted-foreground/40 h-8 w-8" />
            <p className="text-muted-foreground text-sm">
              {search ? "No emails match your search" : "No emails here"}
            </p>
          </div>
        ) : (
          <>
            {threads.map((thread, index) => {
              const account = unified ? accountEmail(thread.accountId) : null;
              const mailbox =
                account && thread.folder.toUpperCase() !== "INBOX" ? thread.folder : null;
              const unread = thread.unreadCount > 0;

              return (
                <div key={thread.key}>
                  {/* The star sits beside the row rather than inside it: a button
                      cannot hold another button. */}
                  <div className="relative">
                    <button
                      type="button"
                      data-testid="thread-row"
                      onClick={() => onSelect(thread)}
                      aria-current={selectedKey === thread.key ? "true" : undefined}
                      className={cn(
                        "hover:bg-accent/60 flex w-full items-start gap-3 py-3 pr-10 pl-4 text-left transition-colors",
                        selectedKey === thread.key && "bg-accent",
                      )}
                    >
                      <span
                        aria-hidden
                        className={cn(
                          "mt-1.5 h-2 w-2 shrink-0 rounded-full",
                          unread ? "bg-primary" : "bg-transparent",
                        )}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-baseline justify-between gap-2">
                          <span
                            className={cn(
                              "truncate text-sm",
                              unread && "font-semibold",
                              thread.messageCount > 1 && !unread && "font-medium",
                            )}
                          >
                            {participantLabel(thread)}
                          </span>
                          <span className="text-muted-foreground shrink-0 text-[11px]">
                            {formatRelativeDate(thread.lastDate)}
                          </span>
                        </span>

                        <span className="mt-0.5 flex items-center gap-1.5">
                          <span
                            className={cn(
                              "truncate text-[13px]",
                              unread ? "text-foreground font-medium" : "text-foreground/90",
                            )}
                          >
                            {thread.subject || "(no subject)"}
                          </span>
                          {thread.isDraft && (
                            <Badge variant="secondary" className="shrink-0 px-1.5 py-0 text-[10px]">
                              Draft
                            </Badge>
                          )}
                          {thread.messageCount > 1 && (
                            <Badge
                              variant="secondary"
                              className="shrink-0 px-1.5 py-0 text-[10px] tabular-nums"
                            >
                              {thread.messageCount}
                            </Badge>
                          )}
                          {thread.hasAttachments && (
                            <Paperclip
                              className="text-muted-foreground h-3 w-3 shrink-0"
                              aria-label="Has attachments"
                            />
                          )}
                        </span>

                        <span className="text-muted-foreground mt-0.5 block truncate text-xs">
                          {thread.snippet || "No preview"}
                        </span>

                        {(account || thread.tags.length > 0) && (
                          <span className="mt-1 flex flex-wrap items-center gap-1">
                            {account && (
                              <span className="text-muted-foreground/80 shrink-0 text-[10px]">
                                {account}
                                {mailbox ? ` · ${mailbox}` : ""}
                              </span>
                            )}
                            {thread.tags.slice(0, 3).map((tag) => (
                              <Badge
                                key={tag}
                                className={cn("px-1.5 py-0 text-[10px]", getTagColor(tag))}
                              >
                                {tag}
                              </Badge>
                            ))}
                            {thread.tags.length > 3 && (
                              <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
                                +{thread.tags.length - 3}
                              </Badge>
                            )}
                          </span>
                        )}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => onToggleStar(thread)}
                      aria-label={thread.isStarred ? "Remove the star" : "Star this conversation"}
                      className="hover:bg-accent absolute top-3 right-2 inline-flex h-6 w-6 items-center justify-center rounded-md"
                    >
                      <Star
                        className={cn(
                          "h-3.5 w-3.5",
                          thread.isStarred
                            ? "fill-yellow-400 text-yellow-400"
                            : "text-muted-foreground/40",
                        )}
                      />
                    </button>
                  </div>
                  {index < threads.length - 1 && <Separator />}
                </div>
              );
            })}

            {hasMore && (
              <div className="flex items-center justify-center py-4">
                {loadingMore ? (
                  <Loader2 className="text-muted-foreground h-4 w-4 animate-spin" />
                ) : (
                  <Button variant="ghost" size="sm" onClick={onLoadMore} className="text-xs">
                    Load more
                  </Button>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </GlassPanel>
  );
}
