"use client";

import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { GlassPanel } from "@/components/ui/glass-panel";
import { MessageList, type MessageListHandle } from "./message-list";
import { COMPOSER_BOX, COMPOSER_SLOT, InputBar, type InputBarHandle } from "./input-bar";
import {
  buildAskBlock,
  subscribeAskSelection,
  type AskedSelection,
} from "@/lib/chat/ask-selection";
import { PluginDialog } from "./plugin-dialog";
import { withDialogQueue, withoutDialog } from "./plugin-dialog-queue";
import { PluginInteractionBar, PluginStatusStrip, PluginWidgetPanel } from "./plugin-interactions";
import { FileDropOverlay } from "./file-drop-overlay";
import { QueuedMessages } from "./queued-messages";
import { cn } from "@/lib/utils";
import { fetchJson, patchJson, deleteJson, isNotFound, postJson } from "@/lib/http";
import { useChatDraft } from "@/hooks/use-chat-draft";
import { useCurrentUser } from "@/hooks/use-current-user";
import { useChatToolConfig } from "@/hooks/use-chat-tool-config";
import { useChatSeen } from "@/hooks/use-chat-seen";
import { SUSPENSION_MIN_HIDDEN_MS, useOnResume } from "@/hooks/use-on-resume";
import { loadDraft } from "@/lib/chat/draft";
import { shouldAutoDeleteSession } from "@/lib/chat/auto-delete";
import { useCompactActivity } from "@/hooks/use-compact-activity";
import { useFileDrop } from "@/hooks/use-file-drop";
import { mergeMessagesWithLive, prependOlderMessages } from "@/lib/chat/merge-live-messages";
import {
  isTempMessage,
  makeCompactionMessage,
  makeTempUserMessage,
} from "@/lib/chat/message-factories";
import {
  dropOptimistic,
  placementForSend,
  settleQueuedMessage,
  settleSentMessage,
} from "@/lib/chat/outbound-message";
import { sendChatMessage } from "@/lib/chat/send-message";
import type { UploadProgress } from "@/lib/files/upload-client";
import { broadcastChatsChanged } from "@/lib/chat/session-events";
import { useChatSessionState } from "./use-chat-session-state";
import { useSessionPrompts } from "./use-session-prompts";
import { useCommandOptions } from "./use-command-options";
import { useStreamingSessions } from "@/hooks/use-streaming-sessions";
import type {
  Message,
  ApprovalData,
  PluginDialogData,
  PluginStatusData,
  PluginWidgetData,
  TokenUsage,
} from "./types";
import { ChatHeader } from "./chat-header";
import { SharedFileSessionProvider } from "./workspace-file";
import { useSessionLinks } from "./session-links-panel";
import { useChatStream } from "./use-chat-stream";
import { useElementWidth } from "@/hooks/use-element-width";
import { CHAT_MIN_WIDTH, useResizableWidth } from "@/hooks/use-resizable-width";
import { PanelResizeHandle, PanelResizeSpacer } from "@/components/layout/panel-resize-handle";
import { ChatPanel, ChatPanelSheet } from "./chat-panel";
import { SESSION_RAIL_WIDTH } from "@/components/session/session-panel";
import { latestShownFile, type ShownFile } from "@/lib/chat/shown-file";
import { unseenSubagentIds } from "@/lib/chat/subagent-meta";
import { CommandSheet } from "./command-sheet";
import { getCommandMeta } from "@/lib/commands/catalog";
import { takesFiles } from "@/lib/commands/arguments";
import { parseCommand } from "@/lib/commands/parse";
import type { CommandPrompt } from "@/lib/commands/types";
import { runChatCommand, type CommandApiResponse } from "@/lib/chat/run-command";
import { TypingIndicator, type TypingUser } from "./typing-indicator";

/**
 * The grip between the panel and the transcript: its own width and the margins
 * either side of it, which the row they share pays for on top of both columns.
 * The coder chat's panel sits the same distance from its transcript.
 */
const PANEL_GRIP_WIDTH = 14;

/** The files panel's width, remembered per browser. */
const FILES_PANEL = {
  storageKey: "saale:ui:chat:filesPanelWidth",
  label: "Resize the files panel",
  defaultWidth: 380,
  minWidth: 280,
  maxWidth: 720,
  handle: "left",
} as const;

/**
 * How long a card stays up once its dialog is answered.
 *
 * A plugin can ask its next question a moment after the last answer, and a card
 * that closes and reopens that fast reads as a flicker.
 */
const PLUGIN_DIALOG_CLOSE_DELAY_MS = 700;

/** How long a typing notice stays up without another event from that account. */
const TYPING_TTL_MS = 5_000;
/** The shortest gap between two typing pings while the draft keeps changing. */
const TYPING_PING_INTERVAL_MS = 2_000;
/** How often expired typing notices are swept off the indicator. */
const TYPING_SWEEP_MS = 1_000;

export function ChatInterface({
  sessionId,
  temporaryMode = false,
  onTemporaryChange = () => {},
  onNewChat,
  mobileListTrigger,
  headerActions,
  hideTemporaryToggle,
  renderWaitingNotice,
  sessionPanel = false,
  goneHref = "/dashboard/chat",
}: {
  sessionId: string;
  temporaryMode?: boolean;
  onTemporaryChange?: (checked: boolean) => void;
  onNewChat: () => void;
  /** Header slot for a view that lists something other than chat sessions. */
  mobileListTrigger?: React.ReactNode;
  /** Extra header controls, rendered last. */
  headerActions?: React.ReactNode;
  /** Hide temporary mode; a coder chat is bound to its worktree. */
  hideTemporaryToggle?: boolean;
  /**
   * Where a chat the server no longer knows sends the user. A deleted coder
   * chat belongs back on its project's list, not in the chat view.
   */
  goneHref?: string;
  /**
   * Coder only: chrome above the composer while the first message is on its
   * way to being answered, which is when the workspace is being built.
   */
  renderWaitingNotice?: (waiting: boolean) => React.ReactNode;
  /**
   * Show the session panel: the workspace, the file the chat last shared and
   * the automations posting into it. A coder chat fills the same panel with its
   * worktree and leaves this off.
   */
  sessionPanel?: boolean;
}) {
  const router = useRouter();
  // Watchers bound to this conversation. feeds the Linked button/panel.
  const { links, reload: reloadLinks } = useSessionLinks(sessionId);
  // The session panel: the tab it shows, and whether it is up. It starts away,
  // so a chat opens on the transcript; the rail of its tabs stays in view.
  // Its width is what the browser remembers.
  const [panelTab, setPanelTab] = useState("status");
  const [panelOpen, setPanelOpen] = useState(false);
  // The share whose file the panel has already opened, so a chat reopened
  // tomorrow does not open it again.
  const revealedShare = useRef<string | null>(null);
  const [measureRow, rowWidth] = useElementWidth();
  // The row is measured before the panel is drawn, so a narrow chat gets the
  // sheet and a wide one the column, with no wrong layout in between.
  const filesRoom = rowWidth === null ? null : rowWidth - PANEL_GRIP_WIDTH;
  const filesInline = filesRoom !== null && filesRoom - FILES_PANEL.minWidth >= CHAT_MIN_WIDTH;
  const filesPanelWidth = useResizableWidth({
    ...FILES_PANEL,
    // Never so wide that the transcript drops under the width the rest of the
    // chat view relies on.
    maxWidth: Math.max(
      FILES_PANEL.minWidth,
      Math.min(FILES_PANEL.maxWidth, (filesRoom ?? FILES_PANEL.maxWidth) - CHAT_MIN_WIDTH),
    ),
  });
  const [messages, setMessages] = useState<Message[]>([]);
  // Older pages of the transcript the reader asked for, and whether the server
  // still has some. The transcript arrives one page at a time: a long chat's
  // whole history is megabytes, and it is read from its tail.
  const [hasEarlier, setHasEarlier] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  // Messages waiting in the send queue (submitted while Pi was working).
  const [queuedMessages, setQueuedMessages] = useState<Message[]>([]);
  // Queued message whose "send now" request is in flight.
  const [sendingQueuedId, setSendingQueuedId] = useState<string | null>(null);
  // The queue is paused: Stop was pressed, so nothing sends until the user
  // sends a new message or pushes a queued one.
  const [queuePaused, setQueuePaused] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  // Bytes of an attachment batch on their way to the workspace. The composer
  // shows them; the turn has not started yet.
  const [uploadProgress, setUploadProgress] = useState<UploadProgress | null>(null);
  const eventSourceRef = useRef<EventSource | null>(null);

  // Composer draft. persisted per session, so it survives navigation.
  const { draft, setDraft, loaded: draftLoaded } = useChatDraft(sessionId);
  // The signed-in account, which attributes shared messages and stops our own
  // typing notices from showing.
  const currentUser = useCurrentUser();
  const currentUserIdRef = useRef(currentUser?.id);
  useEffect(() => {
    currentUserIdRef.current = currentUser?.id;
  }, [currentUser?.id]);
  // Who else is typing in this chat, keyed by account id, with the moment their
  // last notice goes stale.
  const [typing, setTyping] = useState<ReadonlyMap<string, { name: string; expiresAt: number }>>(
    () => new Map(),
  );
  const clearTyping = useCallback(() => {
    setTyping((prev) => (prev.size === 0 ? prev : new Map()));
  }, []);
  // The user's Appearance setting for how the transcript shows turn activity.
  const compactActivity = useCompactActivity();
  // Imperative access to the composer (quote insertion targets its caret).
  const inputBarRef = useRef<InputBarHandle>(null);
  // Imperative access to the message list (jump to the tail on send).
  const messageListRef = useRef<MessageListHandle>(null);
  // Files dropped on the chat surface wait in the composer's pending strip,
  // exactly like the paperclip and a pasted file.
  const handleDroppedFiles = useCallback((files: File[]) => {
    inputBarRef.current?.addFiles(files);
  }, []);
  const { isDragging, dropZoneProps } = useFileDrop(handleDroppedFiles);

  // Session state
  const [pendingApprovals, setPendingApprovals] = useState<ApprovalData[]>([]);
  // Dialogs a plugin opened (`ctx.ui`). The run waits, so one is always shown
  // until it is answered or dismissed.
  const [pluginDialogs, setPluginDialogs] = useState<PluginDialogData[]>([]);
  // The card on screen, which outlives its dialog by a moment (see below).
  const [pluginDialogShown, setPluginDialogShown] = useState<PluginDialogData | null>(null);
  const [pluginDialogHidden, setPluginDialogHidden] = useState(false);
  const [pluginStatuses, setPluginStatuses] = useState<PluginStatusData[]>([]);
  const [pluginWidgets, setPluginWidgets] = useState<PluginWidgetData[]>([]);
  const [tokenUsage, setTokenUsage] = useState<TokenUsage | null>(null);

  // The session's turns, for the card the context ring shows on hover.
  const turnStats = useMemo(() => messages.map((message) => message.stats), [messages]);
  const [isCompacting, setIsCompacting] = useState(false);
  // Tool Pi is running right now (from GET /messages. refresh recovery when
  // the SSE buffer replay is unavailable). Cleared when the tool ends.
  const [activeTool, setActiveTool] = useState<{
    name: string | null;
    startedAt?: string | null;
  } | null>(null);
  // Transient provider failure being retried by Pi. the composer's spinner
  // says nothing went wrong, so the backoff gets its own notice.
  const [retryNotice, setRetryNotice] = useState<{
    attempt: number;
    maxAttempts: number;
    errorMessage: string;
  } | null>(null);
  const { markStreaming, markDone } = useStreamingSessions();
  const reportSeen = useChatSeen(sessionId);
  // Slash command waiting for a choice (an interactive command's prompt).
  const [commandPrompt, setCommandPrompt] = useState<{
    name: string;
    args: string;
    prompt: CommandPrompt;
  } | null>(null);
  const [commandBusy, setCommandBusy] = useState(false);

  // Session metadata (title, model, thinking, tool config) + persistence.
  const {
    sessionTitle,
    editingTitle,
    titleDraft,
    setTitleDraft,
    setEditingTitle,
    modelId,
    setModelId,
    defaultModelId,
    thinkingLevel,
    setThinkingLevel,
    subagentOf,
    archivedReadOnly,
    fileTarget,
    waitForFileTarget,
    isOwner,
    canManage,
    applySession,
    saveTitle,
  } = useChatSessionState(sessionId);
  const { toolConfig, toggleTool } = useChatToolConfig(sessionId);

  const { prompts, refresh: refreshPrompts } = useSessionPrompts(sessionId);
  const { listed: commandOptions, request: requestCommandOptions } = useCommandOptions(sessionId);

  // Abort the in-flight send POST when the component unmounts.
  const abortRef = useRef<AbortController | null>(null);

  // Whether the session is busy. a generation running, or a manual
  // compaction holding it. readable from `handleSend` without making it
  // depend on (and re-create on) every state change.
  const busyRef = useRef(isLoading || isCompacting);

  // False once the component unmounts: async continuations (a compaction
  // request resolving after navigation) must not reopen a connection the
  // unmount cleanup already closed.
  const mountedRef = useRef(true);

  // ─── Data loading ────────────────────────────────────────────────────────

  const loadMessages = useCallback(async (): Promise<void> => {
    try {
      // Stamped BEFORE the request: a turn saved after this moment is not in
      // the response even though it is already in the DB, so the merge has to
      // keep the client's copy of it instead of blanking the step.
      const requestedAt = Date.now();
      const data = await fetchJson<{
        messages: Message[];
        queuedMessages?: Message[];
        hasEarlier?: boolean;
        session: {
          title?: string;
          modelProvider?: string;
          modelName?: string;
          thinkingLevel?: string;
          isGenerating?: boolean;
          isBuilding?: boolean;
          queueHeld?: boolean;
          activeTool?: { name: string | null; startedAt?: string | null } | null;
        };
      }>(`/api/chat/sessions/${sessionId}/messages`);
      // What the transcript already shared is history: the panel is for a file
      // shared from here on.
      revealedShare.current = latestShownFile(data.messages)?.id ?? null;
      // Merge the DB snapshot with client-side-only live messages (in-flight
      // tokens/tools + the optimistic user message whose POST hasn't resolved
      // yet). A stale snapshot fetched before the POST committed must never
      // wipe the just-sent message, or the UI flashes back to the empty state.
      setMessages((prev) =>
        mergeMessagesWithLive(data.messages, prev, {
          requestedAt,
          ...(data.messages[0] && {
            pageStart: { id: data.messages[0].id, createdAt: data.messages[0].createdAt },
          }),
        }),
      );
      setHasEarlier(data.hasEarlier ?? false);
      // A reloaded conversation answers whoever was typing into it.
      clearTyping();
      setQueuedMessages(data.queuedMessages ?? []);
      setQueuePaused(data.session?.queueHeld ?? false);
      setActiveTool(data.session?.activeTool ?? null);
      // A generation the server knows about is in flight right now. spin the
      // composer's stop button even before the stream's first event arrives
      // (a refresh mid-run must not read as idle). Only ever raised here:
      // clearing belongs to the stream's `done` event. A chat building its
      // workspace owes a reply just the same, and nothing streams until the
      // build is done.
      if (data.session?.isGenerating || data.session?.isBuilding) setIsLoading(true);
      applySession(data.session);
    } catch (err) {
      if (isNotFound(err)) {
        router.push(goneHref);
        return;
      }
      console.error("Failed to load the chat messages:", err);
    }
  }, [sessionId, router, applySession, goneHref, clearTyping]);

  // Latest queue for the stream callback below, which is captured once per
  // connection and must not close over stale state.
  const queuedRef = useRef<Message[]>([]);
  useEffect(() => {
    queuedRef.current = queuedMessages;
  }, [queuedMessages]);

  // The file the panel opens: the one the chat last shared. A share that
  // arrives while the chat is open puts the panel up too, which is what
  // `show_file` means. On a phone the sheet would land on top of the answer the
  // file is part of, so the card in the transcript stays the view there.
  const latestShare = useMemo<ShownFile | null>(
    () => (sessionPanel ? latestShownFile(messages) : null),
    [sessionPanel, messages],
  );
  const toolPanelProps = toolConfig && isOwner ? { toolConfig, onToggleTool: toggleTool } : {};

  useEffect(() => {
    if (!latestShare || !filesInline || revealedShare.current === latestShare.id) return;
    revealedShare.current = latestShare.id;
    // The panel opens on the file the panel then resolves; see `ChatPanel`.
    setPanelOpen(true);
  }, [latestShare, filesInline]);

  /**
   * The page above the oldest message on screen.
   *
   * The list keeps its own render window over what it holds, so this runs when
   * the reader has revealed everything loaded and asks for more.
   */
  const loadEarlier = useCallback(async (): Promise<void> => {
    if (!hasEarlier || loadingEarlier) return;
    const oldest = messages[0];
    if (!oldest) return;

    setLoadingEarlier(true);
    try {
      const data = await fetchJson<{ messages: Message[]; hasEarlier?: boolean }>(
        `/api/chat/sessions/${sessionId}/messages?before=${encodeURIComponent(oldest.id)}`,
      );
      setMessages((prev) => prependOlderMessages(data.messages, prev));
      setHasEarlier(data.hasEarlier ?? false);
    } catch (err) {
      console.error("Failed to load earlier messages:", err);
    } finally {
      setLoadingEarlier(false);
    }
  }, [hasEarlier, loadingEarlier, messages, sessionId]);

  /**
   * Queue snapshot from the server (mutation, or a run starting after a
   * delivery). A message that left the queue has been handed to the agent, so
   * the conversation has to be reloaded to show it as a normal message.
   */
  const handleQueueUpdate = useCallback(
    (next: Message[]) => {
      const previous = queuedRef.current;
      setQueuedMessages(next);
      // Optimistic entries are local-only: their real row is in this snapshot
      // (or in flight), so their absence is not a delivery that needs a reload.
      if (
        previous.some(
          (queued) => !isTempMessage(queued) && !next.some((item) => item.id === queued.id),
        )
      ) {
        void loadMessages();
      }
    },
    [loadMessages],
  );

  // A fresh dialog is an interruption worth showing even if the last one was
  // dismissed, and an empty queue hides the "needs your input" row again.
  useEffect(() => {
    setPluginDialogHidden(false);
  }, [pluginDialogs.length]);

  // The server is the authority on what is still waiting: the run is blocked
  // until it is answered, so a dialog has to survive a reload or a reconnect.
  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      try {
        const response = await fetch(
          `/api/plugin-ui/pending?sessionId=${encodeURIComponent(sessionId)}`,
        );
        if (!response.ok) return;
        const data = (await response.json()) as {
          pending?: Array<{ sessionId: string; dialog: PluginDialogData }>;
        };
        if (cancelled) return;
        const next = (data.pending ?? [])
          .filter((entry) => entry.sessionId === sessionId)
          .map((entry) => entry.dialog);
        setPluginDialogs((prev) => withDialogQueue(prev, next));
      } catch (err) {
        console.error("Failed to load the pending plugin dialogs:", err);
      }
    };

    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 3000);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [sessionId]);

  // The card keeps its place while the next dialog is on its way, so a plugin
  // asking one question after another does not close and reopen it.
  useEffect(() => {
    const next = pluginDialogs[0];
    if (next) {
      setPluginDialogShown(next);
      return;
    }
    const timer = setTimeout(() => setPluginDialogShown(null), PLUGIN_DIALOG_CLOSE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [pluginDialogs]);

  const handlePluginDialogSettled = useCallback((id: string) => {
    setPluginDialogs((prev) => withoutDialog(prev, id));
  }, []);

  // Another account typing: their own events are ignored, and a notice lives
  // long enough to cover the pause between two pings. The listener is wired
  // once, so it reads the signed-in id from a ref.
  const handleTyping = useCallback((payload: { userId: string; name: string }) => {
    if (payload.userId === currentUserIdRef.current) return;
    setTyping((prev) => {
      const next = new Map(prev);
      next.set(payload.userId, { name: payload.name, expiresAt: Date.now() + TYPING_TTL_MS });
      return next;
    });
  }, []);

  // Only a chat with someone typing runs the sweep.
  useEffect(() => {
    if (typing.size === 0) return;
    const timer = setInterval(() => {
      const now = Date.now();
      setTyping((prev) => {
        const stale = [...prev.values()].some((entry) => entry.expiresAt <= now);
        if (!stale) return prev;
        const next = new Map(prev);
        for (const [id, entry] of next) if (entry.expiresAt <= now) next.delete(id);
        return next;
      });
    }, TYPING_SWEEP_MS);
    return () => clearInterval(timer);
  }, [typing.size]);

  const typingUsers = useMemo<TypingUser[]>(
    () =>
      [...typing.entries()]
        .filter(([id]) => id !== currentUser?.id)
        .map(([id, entry]) => ({ id, name: entry.name })),
    [typing, currentUser?.id],
  );

  // A new message answers whoever was typing, so the notice goes with it.
  const lastTailRef = useRef<string | null>(null);
  useEffect(() => {
    const last = messages[messages.length - 1];
    const tail = last ? `${last.id}:${last.createdAt}` : null;
    if (tail === lastTailRef.current) return;
    lastTailRef.current = tail;
    clearTyping();
  }, [messages, clearTyping]);

  // Tell the chat someone is typing, at most one ping every couple of seconds.
  // Only a project chat has other viewers, and the stored draft loaded on mount
  // is not typing.
  const typingDraftRef = useRef<string | null>(null);
  const lastTypingPingRef = useRef(0);
  useEffect(() => {
    if (!draftLoaded) {
      typingDraftRef.current = null;
      return;
    }
    if (typingDraftRef.current === null) {
      typingDraftRef.current = draft;
      return;
    }
    const previous = typingDraftRef.current;
    typingDraftRef.current = draft;
    if (draft === previous) return;
    if (draft.trim().length === 0) {
      lastTypingPingRef.current = 0;
      return;
    }
    if (!fileTarget || fileTarget === "user") return;
    const now = Date.now();
    if (now - lastTypingPingRef.current < TYPING_PING_INTERVAL_MS) return;
    lastTypingPingRef.current = now;
    void postJson<void>(`/api/chat/sessions/${sessionId}/typing`, {}).catch((err) => {
      console.error("Failed to publish the typing indicator:", err);
    });
  }, [draft, draftLoaded, fileTarget, sessionId]);

  // Shared stream orchestration (declared before the message handlers it
  // references; `onGenerationEnd` is only invoked after mount, by which time
  // `handleSend` is initialized).
  const { connect, disconnect, reconnect } = useChatStream({
    onTyping: handleTyping,
    sessionId,
    eventSourceRef,
    setMessages,
    setIsLoading,
    setPendingApprovals,
    setPluginDialogs,
    onPluginNotice: (notice) => {
      const notify =
        notice.type === "error"
          ? toast.error
          : notice.type === "warning"
            ? toast.warning
            : toast.info;
      notify(notice.message);
    },
    onPluginStatus: (status) =>
      setPluginStatuses((prev) => {
        const rest = prev.filter((entry) => entry.key !== status.key);
        return status.text === null ? rest : [...rest, status];
      }),
    onPluginWidget: (widget) =>
      setPluginWidgets((prev) => {
        const rest = prev.filter((entry) => entry.key !== widget.key);
        return widget.lines === null ? rest : [...rest, widget];
      }),
    onPluginComposerText: (text) => setDraft(text),
    markDone,
    onGenerationEnd: () => {
      // The generation ended, so any in-flight retry did too. The send queue
      // is drained server-side. this client only observes the result.
      setRetryNotice(null);
    },
    onQueueUpdate: handleQueueUpdate,
    onTokenUsage: setTokenUsage,
    onCompactionStart: () => setIsCompacting(true),
    onCompactionEnd: (summary?: string, tokensBefore?: number) => {
      setIsCompacting(false);
      if (summary) {
        setMessages((prev) => [...prev, makeCompactionMessage(summary, tokensBefore ?? 0)]);
      }
    },
    onStreamError: (message) => {
      setRetryNotice(null);
      if (message.includes("No AI model configured")) {
        toast.error("No AI model configured", {
          description: "Select a default model in Settings > AI & Models to start chatting.",
          action: {
            label: "Open Settings",
            onClick: () => router.push("/dashboard/settings"),
          },
        });
      } else {
        // The run never started (session creation, session state, provider
        // setup). Pi persists nothing for it, so without this the message
        // would sit there unanswered and unexplained.
        toast.error("Response failed", { description: message });
      }
    },
    onReload: () => void loadMessages(),
    onToolEnd: (toolName) => {
      // An automation tool just finished, so the session's linked automations
      // may have changed mid-conversation. Refresh before the next navigation.
      if (!toolName.startsWith("automation_")) return;
      void reloadLinks();
      broadcastChatsChanged();
    },
    onRetryStart: (retry) => setRetryNotice(retry),
    onRetryEnd: () => setRetryNotice(null),
  });

  // ─── Slash commands ──────────────────────────────────────────────────────
  // Every command comes from the shared registry (see `src/lib/commands`),
  // which the Telegram bot reads too. there is no web-only command list.

  const applyCommandResult = useCallback(
    (result: CommandApiResponse, commandArgs: string) => {
      if (result.kind === "prompt") {
        setCommandPrompt({ name: result.name, args: commandArgs, prompt: result.prompt });
        return;
      }
      if (result.kind !== "done") return;

      setCommandPrompt(null);
      const { message, tone, refresh, quiet } = result.outcome;
      if (tone === "error") toast.error(message);
      else if (tone === "info") toast.info(message);
      // A command whose result is already in the transcript has nothing to say.
      else if (!quiet) toast.success(message);

      if (refresh === "messages") void loadMessages();
      if (refresh === "generation") {
        // The server already cancelled the run. mirror the client half of
        // `handleStop`: hold the queue and reconnect so the server re-decides.
        setQueuePaused(true);
        reconnect();
      }
    },
    [loadMessages, reconnect],
  );

  const runCommand = useCallback(
    async (name: string, args = "", value?: string, files?: readonly File[]) => {
      let uploadTarget = fileTarget;
      if (files?.length && !uploadTarget) {
        uploadTarget = await waitForFileTarget();
        if (!uploadTarget) {
          toast.error("Could not load this chat", {
            description: "Attach the file again in a moment.",
          });
          return;
        }
      }
      setCommandBusy(true);
      // A command that renders or summarises answers only when it is done, so
      // the composer would otherwise sit silent for a minute or more.
      const progress = getCommandMeta(name)?.progress;
      const progressToast = progress ? toast.loading(progress) : undefined;
      try {
        const result = await runChatCommand({
          sessionId,
          name,
          args,
          value,
          files,
          fileTarget: uploadTarget ?? undefined,
          onProgress: setUploadProgress,
        });
        if (result.kind === "error") {
          setCommandPrompt(null);
          toast.error("Command failed", { description: result.message });
          return;
        }
        applyCommandResult(result.response, args);
      } catch (err) {
        console.error(`Slash command /${name} failed:`, err);
        setCommandPrompt(null);
        toast.error("Command failed", {
          description: err instanceof Error ? err.message : "Something went wrong.",
        });
      } finally {
        setCommandBusy(false);
        if (progressToast !== undefined) toast.dismiss(progressToast);
      }
    },
    [sessionId, fileTarget, waitForFileTarget, setUploadProgress, applyCommandResult],
  );

  const handleCommandPick = useCallback(
    (name: string) => {
      void runCommand(name);
    },
    [runCommand],
  );

  const handleCommandChoice = useCallback(
    (value: string) => {
      if (!commandPrompt) return;
      void runCommand(commandPrompt.name, commandPrompt.args, value);
    },
    [commandPrompt, runCommand],
  );

  // ─── Message handlers ────────────────────────────────────────────────────

  const handleSend = useCallback(
    async (content: string, files?: File[]) => {
      // A leading `/name` the registry knows is a command, not a message. run
      // it instead of sending it to the model; files the composer attached go
      // with it when the command takes any. Unknown `/foo` falls through and
      // reaches the agent like any other text.
      const parsed = parseCommand(content);
      const meta = parsed ? getCommandMeta(parsed.name) : undefined;
      if (meta && (!files?.length || takesFiles(meta))) {
        void runCommand(meta.name, parsed!.args, undefined, files);
        return;
      }
      let uploadTarget = fileTarget;
      if (files?.length && !uploadTarget) {
        uploadTarget = await waitForFileTarget();
        if (!uploadTarget) {
          toast.error("Could not load this chat", {
            description: "Attach the file again in a moment.",
          });
          return;
        }
      }

      // Sending means the user wants the newest turn. jump to the tail and
      // re-arm auto-scroll, even mid-read of earlier history.
      messageListRef.current?.enableAutoScroll();

      const optimistic = makeTempUserMessage(content, files);
      // While the session is busy. Pi generating, or a compaction holding it
      // the server queues the message (the composer's Queue button shows this
      // is what the send means), so the optimistic copy goes straight into the
      // queue strip. Showing it in the conversation first would flash it as
      // sent, sitting behind the live turn, until the POST response moved it.
      const placement = placementForSend(busyRef.current);
      if (placement === "queue") {
        setQueuedMessages((prev) => [...prev, optimistic]);
      } else {
        setMessages((prev) => [...prev, optimistic]);
        setIsLoading(true);
      }

      const abortController = new AbortController();
      abortRef.current = abortController;

      try {
        const result = await sendChatMessage(sessionId, content, files, {
          signal: abortController.signal,
          onProgress: setUploadProgress,
          fileTarget: uploadTarget ?? undefined,
        });

        // Sending anything resumes a stopped queue (the server clears the hold
        // when it accepts the message).
        if (result.kind === "ok") setQueuePaused(false);

        switch (result.kind) {
          case "not-found":
            router.push(goneHref);
            return;
          case "conflict":
            // Unexpected: the server queues while a generation runs. Nothing
            // was saved, so hand the text back to the composer.
            setMessages((prev) => dropOptimistic(prev, optimistic));
            setQueuedMessages((prev) => dropOptimistic(prev, optimistic));
            setDraft(content);
            toast.error("Could not send message", {
              description: "The message is back in the input box. try again.",
            });
            return;
          case "error":
            throw new Error(result.message);
          case "ok": {
            // The first message names the chat server-side. Take the title from
            // this response so the header and the sidebar lists agree now,
            // instead of at the next reload.
            if (result.title) applySession({ title: result.title });

            const saved: Message = {
              ...optimistic,
              id: result.message.id,
              createdAt: result.message.createdAt,
              attachments: result.message.attachments?.length
                ? result.message.attachments
                : undefined,
            };

            if (result.queued) {
              // Pi is still working: the message waits in the send queue and
              // must not be part of the conversation.
              setMessages((prev) => dropOptimistic(prev, optimistic));
              setQueuedMessages((prev) => settleQueuedMessage(prev, optimistic, saved));
              // Top-center: a bottom toast would cover the composer and the
              // queue strip it is talking about.
              toast.info("Queued", {
                description: "Sent as soon as the current response finishes.",
                position: "top-center",
              });
              // No reconnect: the running generation already streams on this
              // connection, and it drains the queue when it settles.
              return;
            }

            if (result.steered) {
              // The message denied the tool approval it arrived with. say so,
              // top-center: a bottom toast would cover the composer.
              toast.info("Tool approval denied", {
                description:
                  "The pending request was denied and your message went straight to the agent.",
                position: "top-center",
              });
            }

            // Delivered now. If this client misread the session as busy, the
            // message is in the queue strip and has to move into the
            // conversation.
            setQueuedMessages((prev) => dropOptimistic(prev, optimistic, saved));
            setMessages((prev) => settleSentMessage(prev, optimistic, saved));
            if (placement === "queue") setIsLoading(true);

            // Connect to the SSE stream. the server prompts and streams
            // events. A keep-alive observer connection is already open, but
            // it was decided when the chat was idle, so it never claims the
            // pending prompt. Reconnect to force the server to re-decide
            // (prompt, or observe a run already in flight) and dispatch the
            // message to the LLM immediately.
            reconnect();
            return;
          }
        }
      } catch (err) {
        // Only undo the loading state this send raised. when the message was
        // queued, the loading state belongs to the run that made it queue.
        if (placement === "conversation") setIsLoading(false);
        // The message never reached the DB. drop the optimistic copy so a
        // failed send can't linger as a phantom (loadMessages preserves temp
        // user messages while a POST is in flight, so without this cleanup a
        // failure would leave it stuck forever). Skip on abort: that only
        // happens on unmount, where the component is going away anyway.
        if (!(err instanceof Error && err.name === "AbortError")) {
          setMessages((prev) => dropOptimistic(prev, optimistic));
          setQueuedMessages((prev) => dropOptimistic(prev, optimistic));
          // Don't lose what the user typed.
          setDraft(content);
          console.error("Send error:", err);
          toast.error("Failed to send message", {
            description: err instanceof Error ? err.message : "Something went wrong.",
          });
        }
      }
    },
    [
      sessionId,
      router,
      goneHref,
      reconnect,
      setDraft,
      runCommand,
      applySession,
      fileTarget,
      waitForFileTarget,
    ],
  );

  // ─── Send queue actions ──────────────────────────────────────────────────

  const handleEditQueued = useCallback(
    async (messageId: string, content: string) => {
      try {
        const data = await patchJson<{ message: Message }>(
          `/api/chat/sessions/${sessionId}/queue/${messageId}`,
          { content },
        );
        setQueuedMessages((prev) => prev.map((m) => (m.id === messageId ? data.message : m)));
      } catch (err) {
        console.error("Failed to edit queued message:", err);
        toast.error("Failed to update the queued message", {
          description: err instanceof Error ? err.message : "Something went wrong.",
        });
        await loadMessages();
      }
    },
    [sessionId, loadMessages],
  );

  const handleCancelQueued = useCallback(
    async (messageId: string) => {
      try {
        await deleteJson(`/api/chat/sessions/${sessionId}/queue/${messageId}`);
        setQueuedMessages((prev) => prev.filter((m) => m.id !== messageId));
      } catch (err) {
        console.error("Failed to cancel queued message:", err);
        toast.error("Failed to cancel the queued message", {
          description: err instanceof Error ? err.message : "Something went wrong.",
        });
        await loadMessages();
      }
    },
    [sessionId, loadMessages],
  );

  const handleSendQueuedNow = useCallback(
    async (messageId: string) => {
      setSendingQueuedId(messageId);
      messageListRef.current?.enableAutoScroll();
      try {
        const data = await postJson<{ delivered: boolean; mode?: "steered" | "prompt" }>(
          `/api/chat/sessions/${sessionId}/queue/${messageId}`,
          {},
        );
        setQueuePaused(false);
        if (data.mode === "prompt") {
          // Idle session: the prompt path takes over. reconnect so the server
          // claims it and prompts immediately.
          setQueuedMessages((prev) => prev.filter((m) => m.id !== messageId));
          setIsLoading(true);
          reconnect();
        }
        // Steered into the running turn, or prompted: the message is part of
        // the conversation now.
        await loadMessages();
      } catch (err) {
        if (
          err instanceof Error &&
          "status" in err &&
          (err as { status?: number }).status === 409
        ) {
          toast.info("Still busy", {
            description: "The message stays queued and is sent as soon as the run finishes.",
          });
          await loadMessages();
        } else {
          console.error("Failed to send queued message now:", err);
          toast.error("Failed to send the message now", {
            description: err instanceof Error ? err.message : "Something went wrong.",
          });
        }
      } finally {
        setSendingQueuedId(null);
      }
    },
    [sessionId, reconnect, loadMessages],
  );

  const handleEditMessage = useCallback(
    async (messageId: string, newContent: string) => {
      setIsLoading(true);
      try {
        await patchJson<{
          ok: boolean;
          messageId: string;
          streamUrl: string;
        }>(`/api/chat/sessions/${sessionId}/messages/${messageId}`, {
          content: newContent,
        });

        void loadMessages();
        // Force a fresh connection (same rationale as handleSend): the open
        // keep-alive observer was decided when idle and would never claim
        // the pending prompt set by the PATCH.
        reconnect();
      } catch (err) {
        const status =
          err instanceof Error && "status" in err ? (err as { status?: number }).status : undefined;
        if (status === 409) {
          // The run in flight owns the chat: nothing was saved, and the loading
          // state belongs to that run, not to this edit.
          toast.info("Still answering", {
            description: "Edit the message once the current response finishes.",
          });
          void loadMessages();
          connect();
          return;
        }

        setIsLoading(false);
        console.error("Failed to edit the message:", err);
        toast.error("Failed to edit the message", {
          description: err instanceof Error ? err.message : "Something went wrong.",
        });
        await loadMessages();
        // Rethrown so the editor keeps the text that did not land.
        throw err;
      }
    },
    [sessionId, reconnect, connect, loadMessages],
  );

  // ─── MessageList callbacks ───────────────────────────────────────────────
  // Stable identities: MessageList is memoized, so inline arrows here would
  // defeat the memo and re-render every message on each keystroke.

  // A slow branch answers once, however often the action is pressed.
  const forking = useRef(false);

  /** Start a new chat holding this conversation up to the answer that was picked. */
  const handleForkMessage = useCallback(
    (messageId: string) => {
      if (forking.current) return;
      forking.current = true;
      void (async () => {
        try {
          const forked = await postJson<{ sessionId: string; href: string }>(
            `/api/chat/sessions/${sessionId}/fork`,
            { messageId },
          );
          broadcastChatsChanged();
          toast.success("Branched into a new chat");
          router.push(forked.href);
        } catch (err) {
          console.error("Failed to branch the chat:", err);
          toast.error("Could not branch this chat", {
            description: err instanceof Error ? err.message : "Something went wrong.",
          });
        } finally {
          forking.current = false;
        }
      })();
    },
    [sessionId, router],
  );

  const handleApprovalResolved = useCallback((toolCallId: string) => {
    setPendingApprovals((prev) => prev.filter((a) => a.toolCallId !== toolCallId));
  }, []);

  const handleQuoteSelection = useCallback((text: string) => {
    inputBarRef.current?.insertQuote(text);
    // Drop the highlight so the floating Quote button doesn't reappear.
    window.getSelection()?.removeAllRanges();
  }, []);

  // A file selection lands in the composer under its source, focused for the
  // request.
  const handleAskSelection = useCallback((selection: AskedSelection) => {
    inputBarRef.current?.insertBlock(buildAskBlock(selection));
    window.getSelection()?.removeAllRanges();
  }, []);

  useEffect(() => {
    if (archivedReadOnly) return;
    return subscribeAskSelection(handleAskSelection);
  }, [archivedReadOnly, handleAskSelection]);

  const handleStop = useCallback(() => {
    // Stop means "nothing more until I say so": the server pauses the send
    // queue, so queued messages wait for an explicit send/push.
    setQueuePaused(true);
    // Settle through the server's own decision rather than waiting for an
    // abort this process may not own: when the run is already dead (Saale
    // restarted mid-generation) or owned by another process, nothing will
    // ever publish the `done` this client is waiting for. Reconnecting makes
    // the server re-decide with the flags cleared. a stopped session is told
    // `done`, and one whose run is still aborting delivers the tracker's own
    // `done` on the new connection.
    void fetch(`/api/chat/sessions/${sessionId}/stop`, { method: "POST" })
      .catch((err) => {
        console.error("Failed to call stop endpoint:", err);
      })
      .finally(() => {
        if (!mountedRef.current) return;
        reconnect();
      });
  }, [sessionId, reconnect]);

  const handleCompact = useCallback(() => {
    setIsCompacting(true);
    setTokenUsage(null);

    // Add optimistic compaction message so the user sees feedback immediately
    const optimisticId = `temp-compaction-${Date.now()}`;
    setMessages((prev) => [...prev, makeCompactionMessage("", 0, optimisticId)]);

    fetch(`/api/chat/sessions/${sessionId}/compact`, { method: "POST" })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));

        if (!res.ok) {
          // Known conditions. show user-friendly toast
          if (data.error === "already_compacted") {
            toast.info("Already compacted", {
              description: "This conversation was already compacted.",
            });
          } else if (data.error === "nothing_to_compact") {
            toast.info("Nothing to compact", {
              description: "The conversation is too short to compact.",
            });
          } else {
            toast.error("Compaction failed", {
              description: data.message || "Something went wrong.",
            });
          }
          throw new Error(data.message || "Compact failed");
        }

        return data;
      })
      .then(() => {
        void loadMessages();
      })
      .catch((err) => {
        console.error("Failed to compact:", err);
        setMessages((prev) => prev.filter((m) => m.id !== optimisticId));
      })
      .finally(() => {
        setIsCompacting(false);
        // The compaction held the session, so anything sent during it is
        // queued: reconnect so the server re-decides. its idle path drains
        // the send queue. instead of leaving the messages in the strip.
        if (mountedRef.current) {
          reconnect();
        }
      });
  }, [sessionId, reconnect, loadMessages]);

  // ─── Effects ─────────────────────────────────────────────────────────────

  useEffect(() => {
    let cancelled = false;

    const init = async () => {
      await loadMessages();
      // Unmounted mid-load (navigated away): connecting here would open a
      // stream no cleanup would ever close.
      if (cancelled) return;
      // Always connect. the server decides what to do: prompt an unanswered
      // message, observe a live generation (any process), or report done for
      // an idle chat. The connection stays open to pick up future
      // generations live.
      connect();
    };

    void init();

    return () => {
      cancelled = true;
      disconnect();
    };
  }, [sessionId, connect, disconnect, loadMessages]);

  // Session auto-delete on leave: temporary sessions never persist, and a
  // session that was never started (no messages, no draft) goes with the tab.
  // The decision needs the refs below because it runs from an unmount
  // cleanup, where React state values are stale.
  const temporaryRef = useRef(temporaryMode);
  const queuedCountRef = useRef(queuedMessages.length);
  const messagesCountRef = useRef(messages.length);
  const draftRef = useRef(draft);
  const mountTimeRef = useRef(0);

  useEffect(() => {
    mountTimeRef.current = Date.now();
  }, []);

  useEffect(() => {
    temporaryRef.current = temporaryMode;
  }, [temporaryMode]);

  useEffect(() => {
    busyRef.current = isLoading || isCompacting;
  }, [isLoading, isCompacting]);

  useEffect(() => {
    queuedCountRef.current = queuedMessages.length;
  }, [queuedMessages]);

  useEffect(() => {
    messagesCountRef.current = messages.length;
  }, [messages]);

  // A child chat the transcript started is a row the sidebar has to count, and
  // nothing over there was clicked. One announcement per child, however often a
  // live turn re-renders its rows.
  const announcedSubagents = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const fresh = unseenSubagentIds(messages, announcedSubagents.current);
    if (fresh.length === 0) return;
    announcedSubagents.current = new Set([...announcedSubagents.current, ...fresh]);
    broadcastChatsChanged();
  }, [messages]);

  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);

  useEffect(() => {
    if (isLoading) {
      markStreaming(sessionId);
    } else {
      markDone(sessionId);
    }
  }, [isLoading, sessionId, markStreaming, markDone]);

  // A turn that finished while this chat was on screen is one the user read, so
  // the push is skipped on their other devices.
  const wasLoadingRef = useRef(false);
  useEffect(() => {
    if (wasLoadingRef.current && !isLoading) reportSeen();
    wasLoadingRef.current = isLoading;
  }, [isLoading, reportSeen]);

  // Re-sync when the page comes back from a suspension. The SSE connection a
  // frozen app left behind looks alive, so a chat blocked on an approval (or
  // one that finished elsewhere) would sit there showing nothing new. A fresh
  // connection makes the server answer with everything it owes: the replayed
  // buffer, its pending approvals, and its decision for this chat, which
  // reloads the messages for an idle one.
  useOnResume((hiddenForMs) => {
    if (hiddenForMs >= SUSPENSION_MIN_HIDDEN_MS) reconnect();
    void loadMessages();
  });

  useEffect(() => {
    const mountedAt = mountTimeRef.current;

    const tryAutoDelete = () => {
      // In-memory draft state plus a storage read: the pagehide path skips
      // React unmount, so the draft hook's unmount flush hasn't run there.
      const hasDraft = draftRef.current !== "" || loadDraft(sessionId) !== "";
      if (
        !shouldAutoDeleteSession({
          temporary: temporaryRef.current,
          messageCount: messagesCountRef.current,
          hasDraft,
          busy: busyRef.current,
          queuedCount: queuedCountRef.current,
          mountedForMs: Date.now() - mountedAt,
        })
      ) {
        return;
      }

      const url = `${window.location.origin}/api/chat/sessions/${sessionId}`;
      if (navigator.sendBeacon) {
        navigator.sendBeacon(url, new URLSearchParams({ _method: "DELETE" }));
      } else {
        void fetch(url, { method: "DELETE" });
      }
    };

    // Tab close skips React unmount. pagehide is the only reliable signal
    // there (sendBeacon exists exactly for this path).
    const onPageHide = (event: PageTransitionEvent) => {
      if (event.persisted) return; // bfcache: the visit resumes, keep the session
      tryAutoDelete();
    };
    window.addEventListener("pagehide", onPageHide);

    return () => {
      window.removeEventListener("pagehide", onPageHide);
      tryAutoDelete();
    };
  }, [sessionId]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      mountedRef.current = false;
      disconnect();
      abortRef.current?.abort();
    };
  }, [disconnect]);

  // ─── Render ──────────────────────────────────────────────────────────────

  // A reply is owed and nothing of it has started. for a coder chat this is
  // also the window its workspace is built in, before the agent can answer.
  const awaitingFirstReply = isLoading && !messages.some((message) => message.role === "assistant");

  return (
    <SharedFileSessionProvider sessionId={sessionId}>
      <div ref={measureRow} className="relative flex min-h-0 flex-1">
        <div
          data-slot="chat-drop-zone"
          className="relative flex min-h-0 min-w-0 flex-1 flex-col"
          {...dropZoneProps}
        >
          <GlassPanel className="flex flex-1 flex-col overflow-hidden rounded-none border-0 md:rounded-2xl">
            <ChatHeader
              sessionTitle={sessionTitle}
              {...(subagentOf ? { subagentOf } : {})}
              editingTitle={editingTitle}
              titleDraft={titleDraft}
              temporaryMode={temporaryMode}
              isLoading={isLoading}
              sessionId={sessionId}
              modelId={modelId}
              defaultModelId={defaultModelId}
              onModelChange={setModelId}
              settings={{ thinkingLevel, onThinkingChange: setThinkingLevel }}
              onTitleChange={setTitleDraft}
              onStartEditing={() => {
                setEditingTitle(true);
                setTitleDraft(sessionTitle);
              }}
              onCancelEditing={() => {
                setEditingTitle(false);
                setTitleDraft(sessionTitle);
              }}
              onSaveTitle={saveTitle}
              onTemporaryChange={onTemporaryChange}
              isOwner={isOwner}
              canManage={canManage}
              onNewChat={onNewChat}
              {...(sessionPanel && !filesInline
                ? {
                    onToggleSessionPanel: () => setPanelOpen((open) => !open),
                    sessionPanelOpen: panelOpen,
                  }
                : {})}
              linksCount={sessionPanel ? (links?.length ?? 0) : 0}
              linksOpen={panelOpen && panelTab === "status"}
              onToggleLinks={() => {
                if (panelOpen && panelTab === "status") {
                  setPanelOpen(false);
                  return;
                }
                setPanelTab("status");
                setPanelOpen(true);
              }}
              {...(mobileListTrigger ? { mobileListTrigger } : {})}
              {...(headerActions ? { extraActions: headerActions } : {})}
              hideTemporaryToggle={hideTemporaryToggle || !isOwner}
            />

            <div className="flex min-h-0 flex-1 flex-col">
              <MessageList
                ref={messageListRef}
                messages={messages}
                hasEarlier={hasEarlier}
                onLoadEarlier={loadEarlier}
                isLoading={isLoading}
                isCompacting={isCompacting}
                onEditMessage={handleEditMessage}
                {...(!isLoading && !subagentOf && { onForkMessage: handleForkMessage })}
                onQuoteSelection={handleQuoteSelection}
                pendingApprovals={pendingApprovals}
                onApprovalResolved={handleApprovalResolved}
                sessionId={sessionId}
                activeTool={activeTool}
                retry={retryNotice}
                compactActivity={compactActivity}
                viewerId={currentUser?.id}
                isOwner={isOwner}
                canManage={canManage}
              />
            </div>
          </GlassPanel>

          {renderWaitingNotice?.(awaitingFirstReply)}

          <QueuedMessages
            messages={queuedMessages}
            sendingId={sendingQueuedId}
            paused={queuePaused}
            onEdit={handleEditQueued}
            onSendNow={handleSendQueuedNow}
            onCancel={handleCancelQueued}
          />

          <PluginWidgetPanel widgets={pluginWidgets} placement="aboveEditor" />

          <PluginStatusStrip statuses={pluginStatuses} />

          <PluginInteractionBar
            count={pluginDialogHidden ? pluginDialogs.length : 0}
            onReview={() => setPluginDialogHidden(false)}
          />

          <TypingIndicator users={typingUsers} />

          {archivedReadOnly ? (
            <div className={COMPOSER_SLOT}>
              <div className={cn(COMPOSER_BOX, "px-4 py-3")}>
                <p className="text-sm font-medium">This chat is archived</p>
                <p className="text-muted-foreground mt-1 text-xs">
                  Archiving removed its checkout, so it cannot answer any more. The conversation
                  stays here and stays searchable.
                </p>
              </div>
            </div>
          ) : (
            <InputBar
              ref={inputBarRef}
              onSend={handleSend}
              onCommand={handleCommandPick}
              prompts={prompts}
              onPromptsRequested={refreshPrompts}
              commandOptions={commandOptions}
              onCommandOptionsRequested={requestCommandOptions}
              value={draft}
              onValueChange={setDraft}
              isLoading={isLoading}
              onStop={handleStop}
              tokenUsage={tokenUsage}
              turnStats={turnStats}
              isCompacting={isCompacting}
              onCompact={handleCompact}
              uploadProgress={uploadProgress}
            />
          )}

          <PluginWidgetPanel widgets={pluginWidgets} placement="belowEditor" />

          {pluginDialogShown && !pluginDialogHidden && sessionId && (
            <PluginDialog
              sessionId={sessionId}
              dialog={pluginDialogShown}
              onSettled={handlePluginDialogSettled}
              onHide={() => setPluginDialogHidden(true)}
            />
          )}

          <CommandSheet
            open={commandPrompt !== null}
            onOpenChange={(open) => {
              if (!open) setCommandPrompt(null);
            }}
            prompt={commandPrompt?.prompt ?? null}
            busy={commandBusy}
            onSelect={handleCommandChoice}
          />

          {isDragging && <FileDropOverlay />}
        </div>

        {/* The session panel. desktop: a column with its own drag handle.
            phone: the sheet below, so the transcript keeps the screen. */}
        {sessionPanel && filesInline && (
          <>
            {panelOpen ? (
              <PanelResizeHandle
                handle={filesPanelWidth.handleProps}
                dragging={filesPanelWidth.dragging}
              />
            ) : (
              <PanelResizeSpacer />
            )}
            <div
              className="flex shrink-0 flex-col overflow-hidden"
              style={{ width: panelOpen ? filesPanelWidth.width : SESSION_RAIL_WIDTH }}
            >
              <ChatPanel
                sessionId={sessionId}
                tab={panelTab}
                onTabChange={(id) => {
                  setPanelTab(id);
                  setPanelOpen(true);
                }}
                collapsed={!panelOpen}
                onExpand={() => setPanelOpen(true)}
                onCollapse={() => setPanelOpen(false)}
                links={links}
                sharedFile={latestShare}
                messages={messages}
                fileTarget={fileTarget}
                {...toolPanelProps}
              />
            </div>
          </>
        )}

        {sessionPanel && filesRoom !== null && !filesInline && (
          <ChatPanelSheet
            open={panelOpen}
            onOpenChange={setPanelOpen}
            sessionId={sessionId}
            tab={panelTab}
            onTabChange={setPanelTab}
            links={links}
            sharedFile={latestShare}
            messages={messages}
            fileTarget={fileTarget}
            {...toolPanelProps}
          />
        )}
      </div>
    </SharedFileSessionProvider>
  );
}
