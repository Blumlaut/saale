"use client";

import { cn } from "@/lib/utils";
import { MarkdownRenderer, StreamingMarkdown } from "./markdown-renderer";

/**
 * A chat-style prose bubble: the muted rounded card the markdown sits in.
 * Shared by the chat transcript, shared chats and a project's issue pane, so
 * every markdown message wears the same surface.
 */
export function MarkdownBubble({
  content,
  streaming = false,
  hardBreaks = false,
  allowHtml = false,
  className,
}: {
  content: string;
  /** The text is still arriving, so it renders block by block. */
  streaming?: boolean;
  hardBreaks?: boolean;
  allowHtml?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn("bg-muted border-border rounded-2xl border px-4 py-3", className)}
      data-quoteable
    >
      {streaming ? (
        <StreamingMarkdown content={content} />
      ) : (
        <MarkdownRenderer content={content} hardBreaks={hardBreaks} allowHtml={allowHtml} />
      )}
    </div>
  );
}
