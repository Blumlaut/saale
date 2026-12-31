"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Skeleton, SkeletonRegion, SkeletonText } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { fetchJson } from "@/lib/http";
import { formatMessageDate, parseAddresses } from "@/lib/email/utils";
import { getTagColor } from "@/lib/email/tags";
import { ChevronDown, ChevronRight, Loader2, Pencil, Plus, Send, X } from "lucide-react";
import { MessageToolbar } from "./message-toolbar";
import { EmailMessageBody } from "./email-message-body";
import type { EmailMessageDetail } from "./types";

export interface MailThreadViewProps {
  /** The conversation, oldest message first. */
  messages: EmailMessageDetail[];
  loading: boolean;
  allTags: Array<{ name: string; count: number }>;
  onAddTag: (msgId: string, tag: string) => void;
  onRemoveTag: (msgId: string, tag: string) => void;
  onRefresh: () => void;
  onEditDraft: (message: EmailMessageDetail) => void;
  /** Sends a draft as it stands, without opening the composer. */
  onSendDraft: (message: EmailMessageDetail) => void;
  /** The draft whose send is under way, so its button can say so. */
  sendingDraft: string | null;
}

/** What a reader hands its view, whatever shell the reader is drawn in. */
export type MailReaderHandlers = Pick<
  MailThreadViewProps,
  | "allTags"
  | "onAddTag"
  | "onRemoveTag"
  | "onRefresh"
  | "onEditDraft"
  | "onSendDraft"
  | "sendingDraft"
>;

/** Who wrote a message, as the collapsed line names them. */
function authorLabel(message: EmailMessageDetail): string {
  return message.fromName || message.fromEmail || "Unknown sender";
}

/** The parts of a message that arrive when it is read. */
type MessageBody = Pick<
  EmailMessageDetail,
  "bodyHtml" | "bodyText" | "bodyPreview" | "attachments"
>;

/**
 * The bodies of the messages that are open.
 *
 * The sync stores headers only, so a message the user opens for the first time
 * is read from the mail server by the message route, which keeps what it reads.
 */
function useOpenBodies(expanded: string[], messages: EmailMessageDetail[]) {
  const [bodies, setBodies] = useState<Record<string, MessageBody>>({});
  const [failed, setFailed] = useState<Record<string, true>>({});
  const [attempt, setAttempt] = useState(0);
  const asked = useRef(new Set<string>());

  useEffect(() => {
    for (const id of expanded) {
      const message = messages.find((candidate) => candidate.id === id);
      if (!message || message.bodyHtml || message.bodyText || asked.current.has(id)) continue;
      asked.current.add(id);
      fetchJson<{ message: MessageBody }>(`/api/email/messages/${id}`)
        .then((data) => setBodies((prev) => ({ ...prev, [id]: data.message })))
        .catch((err: unknown) => {
          console.error(`Failed to read message ${id}:`, err);
          setFailed((prev) => ({ ...prev, [id]: true }));
        });
    }
  }, [expanded, messages, attempt]);

  const retry = (id: string) => {
    asked.current.delete(id);
    setFailed((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setAttempt((count) => count + 1);
  };

  return { bodies, failed, retry };
}

/** The addresses a message went to, as one line each. */
function recipients(message: EmailMessageDetail): Array<{ label: string; value: string }> {
  const lines = [{ label: "To", value: parseAddresses(message.to).join(", ") }];
  if (message.cc) lines.push({ label: "Cc", value: message.cc });
  return lines.filter((line) => line.value.trim().length > 0);
}

export function MailThreadView({
  messages,
  loading,
  allTags,
  onAddTag,
  onRemoveTag,
  onRefresh,
  onEditDraft,
  onSendDraft,
  sendingDraft,
}: MailThreadViewProps) {
  /** Open messages, by id. The newest is open until the reader says otherwise. */
  const [expanded, setExpanded] = useState<string[]>([]);
  const [addingTagFor, setAddingTagFor] = useState<string | null>(null);
  const [newTag, setNewTag] = useState("");

  const newestId = messages.at(-1)?.id ?? null;
  const { bodies, failed, retry } = useOpenBodies(expanded, messages);

  useEffect(() => {
    setExpanded(newestId ? [newestId] : []);
  }, [newestId]);

  const subject = messages.at(-1)?.subject || "(no subject)";
  // A conversation is opened from one mailbox, so its messages share a folder.
  const folder = messages[0]?.folder ?? null;
  const tagSuggestions = useMemo(() => allTags.map((tag) => tag.name).filter(Boolean), [allTags]);

  const toggle = (messageId: string) => {
    setExpanded((prev) =>
      prev.includes(messageId) ? prev.filter((id) => id !== messageId) : [...prev, messageId],
    );
  };

  const submitTag = (messageId: string) => {
    onAddTag(messageId, newTag);
    setNewTag("");
    setAddingTagFor(null);
  };

  if (loading) {
    return (
      <SkeletonRegion label="Reading the thread" className="flex min-h-0 flex-1 flex-col">
        <div className="border-border/30 space-y-2 border-b px-4 py-3 md:px-6">
          <Skeleton className="h-4 w-1/2 rounded-md" />
          <Skeleton className="h-2.5 w-32 rounded-md" />
        </div>
        <div className="flex flex-col gap-4 p-4 md:p-6">
          {[0, 1].map((index) => (
            <div key={index} className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <Skeleton className="h-3 w-28 rounded-md" />
                <Skeleton className="h-2.5 w-20 rounded-md" />
              </div>
              <Skeleton className="h-2.5 w-40 rounded-md" />
              <SkeletonText lines={3} />
            </div>
          ))}
        </div>
      </SkeletonRegion>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-border/30 shrink-0 border-b px-4 py-3 md:px-6">
        <h2 className="truncate text-base font-semibold">{subject}</h2>
        <p className="text-muted-foreground text-[11px]">
          {folder ? `${folder} · ` : ""}
          {messages.length} {messages.length === 1 ? "message" : "messages"}
        </p>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {messages.map((message, index) => {
          const open = expanded.includes(message.id);
          const isDraft = message.isDraft ?? false;
          const isNewest = index === messages.length - 1;
          const read = bodies[message.id];
          const content = read ? { ...message, ...read } : message;
          const unreadBody = !read && !message.bodyHtml && !message.bodyText;
          const pending = unreadBody && !failed[message.id];

          return (
            <Collapsible
              key={message.id}
              open={open}
              onOpenChange={() => toggle(message.id)}
              className={cn("border-border/30 border-b last:border-b-0", isNewest && "bg-muted/20")}
            >
              <CollapsibleTrigger className="hover:bg-accent/40 flex w-full items-start gap-2 px-4 py-2.5 text-left transition-colors md:px-6">
                {open ? (
                  <ChevronDown className="text-muted-foreground mt-0.5 h-3.5 w-3.5 shrink-0" />
                ) : (
                  <ChevronRight className="text-muted-foreground mt-0.5 h-3.5 w-3.5 shrink-0" />
                )}
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline justify-between gap-2">
                    <span
                      className={cn(
                        "truncate text-sm",
                        message.isRead ? "font-medium" : "font-semibold",
                      )}
                    >
                      {authorLabel(message)}
                    </span>
                    <span className="text-muted-foreground shrink-0 text-[11px]">
                      {formatMessageDate(message.date)}
                    </span>
                  </span>
                  <span className="text-muted-foreground mt-0.5 block truncate text-xs">
                    {open ? message.fromEmail : message.bodyPreview || message.fromEmail}
                  </span>
                </span>
                {isDraft && (
                  <Badge variant="secondary" className="shrink-0 px-1.5 py-0 text-[10px]">
                    Draft
                  </Badge>
                )}
              </CollapsibleTrigger>

              <CollapsibleContent>
                <div className="px-4 pb-4 md:px-6">
                  <div className="flex flex-col gap-1">
                    {recipients(message).map((line) => (
                      <p key={line.label} className="text-muted-foreground text-xs">
                        {line.label}: {line.value}
                      </p>
                    ))}
                  </div>

                  <div className="mt-2 flex flex-wrap items-center gap-1">
                    {message.tags.map((tag) => (
                      <Badge
                        key={tag}
                        className={cn("cursor-pointer px-2 py-0.5 text-xs", getTagColor(tag))}
                        onClick={() => onRemoveTag(message.id, tag)}
                        title={`Remove "${tag}"`}
                      >
                        {tag}
                        <X className="ml-0.5 h-2.5 w-2.5 opacity-60" />
                      </Badge>
                    ))}
                    <Popover
                      open={addingTagFor === message.id}
                      onOpenChange={(next) => setAddingTagFor(next ? message.id : null)}
                    >
                      <PopoverTrigger>
                        <span className="hover:bg-accent/60 border-border/40 inline-flex h-5 items-center gap-1 rounded-md border px-1.5 text-[11px]">
                          <Plus className="h-3 w-3" aria-hidden />
                          Tag
                        </span>
                      </PopoverTrigger>
                      <PopoverContent className="w-56" align="start">
                        <div className="flex flex-col gap-2">
                          <p className="text-sm font-medium">Add tag</p>
                          <div className="flex gap-1.5">
                            <Input
                              autoFocus
                              value={newTag}
                              onChange={(event) => setNewTag(event.target.value)}
                              onKeyDown={(event) => {
                                if (event.key === "Enter") submitTag(message.id);
                                if (event.key === "Escape") {
                                  setAddingTagFor(null);
                                  setNewTag("");
                                }
                              }}
                              placeholder="Tag name"
                              className="h-8"
                            />
                            <Button size="sm" className="h-8" onClick={() => submitTag(message.id)}>
                              Add
                            </Button>
                          </div>
                          {tagSuggestions.length > 0 && (
                            <div className="flex flex-wrap gap-1">
                              {tagSuggestions
                                .filter((name) => !message.tags.includes(name))
                                .slice(0, 6)
                                .map((name) => (
                                  <button
                                    key={name}
                                    type="button"
                                    onClick={() => {
                                      onAddTag(message.id, name);
                                      setAddingTagFor(null);
                                    }}
                                    className={cn(
                                      "rounded-md px-2 py-0.5 text-xs transition-opacity hover:opacity-80",
                                      getTagColor(name),
                                    )}
                                  >
                                    + {name}
                                  </button>
                                ))}
                            </div>
                          )}
                        </div>
                      </PopoverContent>
                    </Popover>
                  </div>

                  <div className="mt-3">
                    {pending ? (
                      <SkeletonRegion
                        label="Reading this message from the mail server"
                        className="flex flex-col gap-3"
                      >
                        <SkeletonText lines={4} />
                        <SkeletonText lines={2} />
                      </SkeletonRegion>
                    ) : failed[message.id] ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-muted-foreground text-xs">
                          The mail server did not send this message.
                        </p>
                        <Button
                          variant="secondary"
                          size="sm"
                          className="h-7 text-xs"
                          onClick={() => retry(message.id)}
                        >
                          Try again
                        </Button>
                      </div>
                    ) : (
                      <EmailMessageBody message={content} />
                    )}
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    {isDraft && (
                      <>
                        <Button
                          size="sm"
                          className="h-8 gap-1.5 text-xs"
                          onClick={() => onSendDraft(message)}
                          disabled={sendingDraft === message.id}
                        >
                          {sendingDraft === message.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Send className="h-3.5 w-3.5" />
                          )}
                          {sendingDraft === message.id ? "Sending..." : "Send"}
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          className="h-8 gap-1.5 text-xs"
                          onClick={() => onEditDraft(message)}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                          Edit draft
                        </Button>
                      </>
                    )}
                    <MessageToolbar message={content} onRefresh={onRefresh} />
                  </div>
                </div>
              </CollapsibleContent>
            </Collapsible>
          );
        })}
      </div>
    </div>
  );
}
