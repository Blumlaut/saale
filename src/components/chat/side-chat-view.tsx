"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Bot, ChevronLeft, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { fetchJson, postJson } from "@/lib/http";
import { MessageList } from "./message-list";
import { useChatStream } from "./use-chat-stream";
import type { Message } from "./types";

/**
 * A side chat inside the Agents panel: the child's transcript and composer,
 * beside the main chat instead of on a page of its own.
 *
 * The stream is the child's own, so a reply lands here while the main chat
 * keeps running. The toggle posts a finished answer into the main chat as a
 * message of its own; it stays off by default so a question never interrupts
 * the work it asks about.
 */
export function SideChatView({
  parentSessionId,
  sessionId,
  title,
  onBack,
}: {
  parentSessionId: string;
  sessionId: string;
  title: string;
  onBack: () => void;
}) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [draft, setDraft] = useState("");
  const [reportBack, setReportBack] = useState(false);
  const [error, setError] = useState("");
  const eventSourceRef = useRef<EventSource | null>(null);
  // Answers already posted to the main chat, and the ones on screen when the
  // view opened: only answers that arrive while it is open get posted.
  const reportedRef = useRef<ReadonlySet<string>>(new Set());
  const seededRef = useRef(false);

  const loadMessages = useCallback(() => {
    return fetchJson<{ messages: Message[] }>(
      `/api/chat/sessions/${encodeURIComponent(sessionId)}/messages`,
    )
      .then((data) => {
        setMessages(data.messages);
        if (!seededRef.current) {
          seededRef.current = true;
          reportedRef.current = new Set(
            data.messages
              .filter((message) => message.role === "assistant")
              .map((message) => message.id),
          );
        }
      })
      .catch((err: unknown) => {
        console.error(`Failed to load the side chat ${sessionId}:`, err);
      });
  }, [sessionId]);

  const { connect, disconnect, reconnect } = useChatStream({
    sessionId,
    eventSourceRef,
    setMessages,
    setIsLoading,
    setPendingApprovals: () => {},
    setPluginDialogs: () => {},
    markDone: () => {},
    onReload: () => void loadMessages(),
  });

  useEffect(() => {
    void loadMessages();
    connect();
    return () => disconnect();
  }, [sessionId, loadMessages, connect, disconnect]);

  useEffect(() => {
    if (!reportBack || isLoading) return;
    const last = [...messages].reverse().find((message) => message.role === "assistant");
    if (!last || reportedRef.current.has(last.id)) return;
    reportedRef.current = new Set([...reportedRef.current, last.id]);
    postJson(`/api/chat/sessions/${encodeURIComponent(parentSessionId)}/messages`, {
      content: `Side chat answer (${title}):\n\n${last.content}`,
    }).catch((err: unknown) => {
      console.error("Failed to send the side chat answer to the main chat:", err);
    });
  }, [reportBack, isLoading, messages, parentSessionId, title]);

  const send = async () => {
    const content = draft.trim();
    if (!content || isLoading) return;
    setDraft("");
    setError("");
    try {
      await postJson(`/api/chat/sessions/${encodeURIComponent(sessionId)}/messages`, { content });
      setIsLoading(true);
      reconnect();
    } catch (err) {
      console.error(`Failed to send in the side chat ${sessionId}:`, err);
      setError(err instanceof Error ? err.message : "Could not send that message");
      setDraft(content);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b px-2 py-1.5">
        <Button variant="ghost" size="icon-sm" aria-label="Back to all agents" onClick={onBack}>
          <ChevronLeft className="h-3.5 w-3.5" />
        </Button>
        <span className="min-w-0 flex-1 truncate text-xs font-medium">{title}</span>
      </div>
      <div className="border-border/30 bg-muted/50 flex shrink-0 items-center justify-between gap-2 border-b px-3 py-2">
        <span className="min-w-0 text-xs font-medium">Send answer to main chat</span>
        <Switch
          checked={reportBack}
          onCheckedChange={setReportBack}
          aria-label="Send answer to main chat"
        />
      </div>
      <div className="flex min-h-0 flex-1 flex-col">
        {messages.length === 0 && !isLoading ? (
          <div className="flex flex-col items-center px-4 py-10 text-center">
            <Bot className="text-muted-foreground/50 mb-3 h-8 w-8" />
            <p className="text-sm font-medium">Ask about the main chat</p>
            <p className="text-muted-foreground mt-1 text-xs">
              It reads the first request and the latest turns, and changes nothing.
            </p>
          </div>
        ) : (
          <MessageList messages={messages} isLoading={isLoading} />
        )}
      </div>
      {error ? (
        <p className="text-destructive shrink-0 px-3 py-1 text-xs break-words">{error}</p>
      ) : null}
      <div className="shrink-0 px-2 py-2">
        <div className="border-input bg-card flex items-end gap-2 rounded-2xl border px-3 py-2">
          <Textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void send();
              }
            }}
            placeholder="Ask about the main chat…"
            aria-label="Ask about the main chat"
            rows={1}
            className="max-h-[120px] min-h-[40px] w-full resize-none border-0 bg-transparent p-2 text-xs leading-6 shadow-none focus-visible:ring-0 md:text-xs"
          />
          <Button
            size="icon"
            onClick={() => void send()}
            disabled={!draft.trim() || isLoading}
            aria-label="Send"
            className="shrink-0"
          >
            <Send className="h-4 w-4" />
          </Button>
        </div>
      </div>
    </div>
  );
}
