"use client";

import {
  memo,
  forwardRef,
  useEffect,
  useRef,
  useState,
  useMemo,
  useCallback,
  useImperativeHandle,
} from "react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Spinner } from "@/components/ui/spinner";
import { ChatWelcome } from "./chat-empty-state";
import { Textarea } from "@/components/ui/textarea";
import { downloadFile } from "@/lib/download";
import { isSendKey } from "@/lib/chat/enter-to-send";
import { MarkdownBubble } from "./markdown-bubble";
import { LightboxImage } from "./image-lightbox";
import { ApprovalMessage } from "./approval-message";
import { CompactionMessage } from "./compaction-message";
import { CopyButton } from "@/components/shared/copy-button";
import { MessageStats } from "./message-stats";
import { SelectionQuoteButton } from "./selection-quote-button";
import { ToolCallGroup } from "./tool-call-group";
import { CompactActivity } from "./compact-activity";
import { compactBlocks } from "./compact-blocks";
import { splitToolCalls } from "./tool-cards";
import { ToolCallView } from "./tool-call-view";
import { toolMark } from "./tool-marks";
import { ProviderErrorNotice } from "./provider-error-notice";
import { formatProviderError } from "@/lib/pi/provider-error";
import { groupMessages, type MessageGroup } from "@/lib/chat/group-messages";
import { ChatNotice } from "./chat-notice";
import {
  STEP_REVEAL_ROWS,
  WINDOW_ROW_BUDGET,
  revealStartFor,
  stepWindowStart,
  tailWindowStart,
  windowAnchor,
  type WindowTurns,
} from "@/lib/chat/render-window";
import { dropBlankText } from "@/lib/chat/turn-text";
import { stripAttachmentPromptText } from "@/lib/strip-attachment-prompt";
import { getAssistantCopyText } from "@/lib/chat/copy-response";
import { isStreamingMessage, messageKey } from "@/lib/chat/message-factories";
import { formatFileSize, cn } from "@/lib/utils";
import { AgentAvatar } from "@/components/brand/agent-avatar";
import { UserAvatar } from "@/components/profile/user-avatar";
import { ParticipantAvatar } from "./participant-avatar";
import type { ChatParticipant } from "@/lib/cowork/types";
import type { ApprovalData, Message, AttachmentData, ToolCallData } from "./types";
import {
  CheckCircle,
  ChevronDown,
  ChevronRight,
  History,
  Lightbulb,
  Pencil,
  X,
  FileText,
  File as FileIcon,
  AlertTriangle,
  GitBranch,
} from "lucide-react";

export interface MessageListHandle {
  /** Jump to the latest message and re-arm auto-scroll. */
  enableAutoScroll: () => void;
}

interface MessageListProps {
  messages: Message[];
  isLoading?: boolean;
  isCompacting?: boolean;
  onEditMessage?: (messageId: string, newContent: string) => Promise<void>;
  /** Start a new chat from this conversation, up to and including the answer. */
  onForkMessage?: (messageId: string) => void;
  /** Inserts a quoted selection into the composer. */
  onQuoteSelection?: (text: string) => void;
  pendingApprovals?: ApprovalData[];
  onApprovalResolved?: (toolCallId: string) => void;
  sessionId?: string;
  /** The tool Pi is currently running (from the session, for refresh recovery). */
  activeTool?: { name: string | null; startedAt?: string | null } | null;
  /** Set while a failed provider call is being retried. */
  retry?: { attempt: number; maxAttempts: number; errorMessage: string } | null;
  /**
   * Condense each turn's reasoning and tool calls into one line each, instead
   * of a card and a thinking block per step (the user's Appearance setting).
   * Defaults to the step-by-step transcript.
   */
  compactActivity?: boolean;
  /** The server holds turns older than the ones on screen. */
  hasEarlier?: boolean;
  /** Read the page above the oldest message on screen. */
  onLoadEarlier?: () => void;
  /** The signed-in account, whose messages stay right-aligned and editable. */
  viewerId?: string | null | undefined;
  /** The viewer owns the workspace. a sender-less message is the owner's own. */
  isOwner?: boolean;
  /** The viewer may answer pending tool approvals. */
  canManage?: boolean;
}

const BOTTOM_EPSILON_PX = 1; // px from the tail that still counts as the tail
/** How close to the tail, while scrolling *toward* it, counts as arriving. */
const RETURN_BAND_PX = 80;
/** Touch drag distance that counts as a deliberate scroll, not a tap. */
const TOUCH_SLOP_PX = 4;
/**
 * How long after a scroll input (wheel, touch, key, scrollbar press) the view
 * still counts as the user's.
 *
 * The follow waits out a gesture, so a token arriving mid-wheel cannot pull
 * the view back down under the reader.
 */
const INPUT_GRACE_MS = 500;

/** The scroll offset that pins a container to its tail. */
const tailOffset = (el: HTMLElement) => Math.max(0, el.scrollHeight - el.clientHeight);

/**
 * Is the view sitting on the tail (within `band`)?
 *
 * Deliberately tight by default. A follow leaves the view clamped exactly at the
 * tail, so anything further away was moved by the user. and the old 80px "at
 * bottom" band is what let auto-scroll re-arm itself from the user's own scroll
 * event and pull a wheel tick straight back down.
 */
const atTail = (el: HTMLElement, band = BOTTOM_EPSILON_PX) => tailOffset(el) - el.scrollTop <= band;

/** What a group is rendered under: its first message's key, which a rebuild keeps. */
const groupAnchor = (group: MessageGroup): string =>
  group.type === "assistant-group" ? messageKey(group.messages[0]!) : messageKey(group.message);

/**
 * Memoized: the composer draft lives in ChatInterface, so an un-memoized list
 * would re-parse every message's markdown on each keystroke. Props are all
 * primitives or state objects that only change when the conversation does.
 */
export const MessageList = memo(
  forwardRef<MessageListHandle, MessageListProps>(function MessageList(
    {
      messages,
      isLoading,
      isCompacting,
      onEditMessage,
      onForkMessage,
      onQuoteSelection,
      pendingApprovals = [],
      onApprovalResolved,
      sessionId,
      activeTool,
      retry,
      compactActivity = false,
      hasEarlier = false,
      onLoadEarlier,
      viewerId,
      isOwner = true,
      canManage = true,
    },
    ref,
  ) {
    const containerRef = useRef<HTMLDivElement>(null);
    /** The transcript itself, whose height changes are what the follow watches. */
    const contentRef = useRef<HTMLDivElement>(null);
    const [isAtBottom, setIsAtBottom] = useState(true);
    // Auto-scroll is armed until the user scrolls away from the tail. Re-armed
    // by scrolling back down, the jump-to-bottom button, and enableAutoScroll
    // (send, approval). Kept separate from isAtBottom, which is purely
    // scroll-derived and also selects the render window.
    // A ref, not state: every reader of it is an input handler or the follow
    // itself, and all of them need the value synchronously. a token can commit
    // in the same frame as the user's wheel, and a stale `true` read from the
    // last render would drag the view back down over them.
    const autoScrollRef = useRef(true);
    const armAutoScroll = useCallback((armed: boolean) => {
      autoScrollRef.current = armed;
    }, []);
    /** The position the last scroll event reported. Every movement reaches us
     * as a scroll event. ours, the user's, the browser's. and unlike a read
     * after a programmatic scroll, a dispatched event is never stale. */
    const observedTopRef = useRef(0);
    const touchStartYRef = useRef<number | null>(null);
    /** When the last scroll input arrived (see `INPUT_GRACE_MS`). */
    const lastInputAtRef = useRef(Number.NEGATIVE_INFINITY);
    /**
     * The row the top of the view starts at, how far its own top sits from the
     * box's top edge, and how tall it was. The measure a reflow is held by.
     */
    const anchorRef = useRef<{ el: HTMLElement; offset: number; height: number } | null>(null);
    /** A pointer or finger is down on the transcript right now (a scrollbar
     * drag reports its movement without any further input event). */
    const pointerDownRef = useRef(false);
    /**
     * Is the view the user's to move right now?
     *
     * A scroll input says yes as it happens, and keeps saying it for a moment
     * after, so the follow holds off until the gesture is over.
     */
    const userIsDriving = useCallback(
      () => pointerDownRef.current || Date.now() - lastInputAtRef.current < INPUT_GRACE_MS,
      [],
    );
    const noteInput = useCallback(() => {
      lastInputAtRef.current = Date.now();
    }, []);

    // Bump on content changes so the selection-quote button can re-check a
    // selection after streaming tokens or a DB reload shift the layout. Only
    // while something is actually selected: unconditional bumps re-rendered
    // the whole transcript a second time for every token.
    const [selectionVersion, setSelectionVersion] = useState(0);
    useEffect(() => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed) return;
      setSelectionVersion((v) => v + 1);
    }, [messages]);

    // Group consecutive assistant messages that share a parentMessageId
    const groupedMessages = useMemo(() => groupMessages(messages), [messages]);

    // ── Render window ────────────────────────────────────────────────────────
    // What each turn costs to mount, read per turn as the window walks back.
    // The condensed transcript folds a run into a line or two, so its cost
    // there is the lines it shows. Capped at a window's worth whatever the
    // shape: past that a turn folds its own rows.
    const windowTurns = useMemo<WindowTurns>(() => {
      const costs = new Map<number, number>();
      return {
        length: groupedMessages.length,
        anchor: (index) => groupAnchor(groupedMessages[index]!),
        prompt: (index) => groupedMessages[index]!.type !== "assistant-group",
        rows: (index) => {
          const cached = costs.get(index);
          if (cached !== undefined) return cached;
          const group = groupedMessages[index]!;
          const rows =
            group.type !== "assistant-group"
              ? 1
              : compactActivity
                ? compactBlocks(group.messages, splitToolCalls).length
                : group.messages.length;
          const capped = Math.min(rows, WINDOW_ROW_BUDGET);
          costs.set(index, capped);
          return capped;
        },
      };
    }, [groupedMessages, compactActivity]);

    // `revealedFrom`: the user asked for earlier turns. that start stays frozen,
    // so a reveal is never undone under a reader's feet.
    // `pinnedStart`: the window held while they are scrolled away from the bottom.
    const [revealedFrom, setRevealedFrom] = useState<number | null>(null);
    const [pinnedStart, setPinnedStart] = useState<number | null>(null);
    // The turn the tail window starts at, held across renders, so a run that
    // keeps working appends below it. See `tailWindowStart` for when it lets go.
    const [tailAnchor, setTailAnchor] = useState<string | null>(null);
    const tailStart = useMemo(
      () => tailWindowStart(windowTurns, tailAnchor),
      [windowTurns, tailAnchor],
    );
    useEffect(() => {
      const next = windowAnchor(windowTurns, tailStart);
      if (next !== tailAnchor) setTailAnchor(next);
    }, [windowTurns, tailStart, tailAnchor]);
    // A start past the last turn holds nothing: the transcript shrank under a
    // window that was opened on a longer one (a compaction, a reload).
    const heldStart = (start: number | null) =>
      start !== null && start < groupedMessages.length ? start : tailStart;
    const windowStart =
      revealedFrom !== null
        ? heldStart(revealedFrom)
        : isAtBottom
          ? tailStart
          : heldStart(pinnedStart);

    /**
     * Note the row the reader's view starts at, for the next reflow to hold.
     *
     * The reveal control sits above the messages, and a prepend leaves it
     * exactly where it was, so it is no measure of where the reader is. Within
     * a row, the bubble is: a turn's row is tall enough that the message a
     * reader is on drifts inside it when the box widens.
     */
    const noteAnchor = useCallback(() => {
      const el = containerRef.current;
      const content = contentRef.current;
      if (!el || !content) return;
      const viewTop = el.getBoundingClientRect().top;
      for (const row of content.children) {
        if (!(row instanceof HTMLElement) || row.dataset.earlierControl !== undefined) continue;
        if (row.getBoundingClientRect().bottom <= viewTop) continue;
        const bubble = [...row.querySelectorAll<HTMLElement>("[data-quoteable]")].find(
          (candidate) => candidate.getBoundingClientRect().bottom > viewTop,
        );
        const anchor = bubble ?? row;
        const rect = anchor.getBoundingClientRect();
        anchorRef.current = { el: anchor, offset: rect.top - viewTop, height: rect.height };
        return;
      }
      anchorRef.current = null;
    }, []);

    // Track scroll position. arm/disarm auto-scroll with the scroll position
    const handleScroll = useCallback(() => {
      const el = containerRef.current;
      if (!el) return;
      const atBottom = atTail(el);
      // A follow only ever moves the view *down*, so a position above the last
      // one we saw cannot be ours: the user dragged the scrollbar, pressed a
      // key, or the window changed under them. Their position wins.
      const movedUp = el.scrollTop < observedTopRef.current - BOTTOM_EPSILON_PX;
      const movedDown = el.scrollTop > observedTopRef.current + BOTTOM_EPSILON_PX;
      // Past the tail means the box grew or the content shrank under the view,
      // and the browser clamped it back.
      const clamped = observedTopRef.current > tailOffset(el) + BOTTOM_EPSILON_PX;
      observedTopRef.current = el.scrollTop;
      setIsAtBottom(atBottom);
      // Reading back: pin the window where the user left it, so arriving turns
      // only append below. Back at the bottom, follow the tail again, and drop
      // whatever they revealed on the way: the tail is the whole window again.
      setPinnedStart(atBottom ? null : windowStart);
      if (atBottom && !isAtBottom) setRevealedFrom(null);
      if (movedUp) {
        // Above the last position we saw: nothing drags the view *up* on its
        // own except the browser safeguarding the reader's place, and that is
        // still the reader's place. A clamp is the browser's, so following
        // keeps whatever state it had.
        if (!clamped) armAutoScroll(false);
      } else if (!clamped && (atBottom || (movedDown && atTail(el, RETURN_BAND_PX)))) {
        // On the tail, or moving back down into it. A fling coasts in long
        // after its last input, so the movement need not be recent; a clamp is
        // the one arrival that is the browser's doing.
        armAutoScroll(true);
      }
      // Following pins the tail itself, so the row worth holding is only ever
      // the one a reader scrolled to.
      if (!autoScrollRef.current) noteAnchor();
    }, [windowStart, armAutoScroll, isAtBottom, noteAnchor]);

    // Input drives the view, never the other way round: wheel, touch and keys
    // release auto-scroll as they happen, before the follow effect can pull the
    // view back to the tail. Scrolling back down to the tail re-arms it.
    const handleWheel = useCallback(
      (e: React.WheelEvent) => {
        const el = containerRef.current;
        if (!el) return;
        noteInput();
        // `scrollTop > 0`: a transcript that fits cannot scroll up, so an
        // upward wheel there is not the user leaving the tail.
        if (e.deltaY < 0) {
          if (el.scrollTop > 0) armAutoScroll(false);
        } else if (e.deltaY > 0 && atTail(el)) {
          armAutoScroll(true);
        }
      },
      [armAutoScroll, noteInput],
    );

    const handlePointerDown = useCallback(
      (e: React.PointerEvent) => {
        const el = containerRef.current;
        if (!el) return;
        pointerDownRef.current = true;
        // A press in the scrollbar gutter (inside the container's box, outside
        // its content area) starts a thumb drag. a scroll input like any other.
        // A press on the content is a click, and the block it unfolds has to
        // keep the view on the tail it was looking at.
        const gutter = el.offsetWidth - el.clientWidth;
        if (gutter > 0 && e.nativeEvent.offsetX >= el.clientWidth) {
          noteInput();
          armAutoScroll(false);
        }
      },
      [armAutoScroll, noteInput],
    );

    const handleKeyDown = useCallback(
      (e: React.KeyboardEvent) => {
        const target = e.target as HTMLElement | null;
        // Keys typed into a message's editor are not a scroll.
        if (target?.closest("input, textarea, [contenteditable='true']")) return;
        if (e.key === "PageUp" || e.key === "ArrowUp" || e.key === "Home") {
          noteInput();
          armAutoScroll(false);
        } else if (e.key === "End" || e.key === "PageDown" || e.key === "ArrowDown") {
          // Following is what jumping to the end means.
          noteInput();
          const el = containerRef.current;
          if (e.key === "End" && el) armAutoScroll(true);
        }
      },
      [armAutoScroll, noteInput],
    );

    // A release anywhere ends the drag (a thumb dragged out of the panel still
    // releases): the transcript must not think the reader is in charge forever.
    useEffect(() => {
      const release = () => {
        pointerDownRef.current = false;
      };
      window.addEventListener("pointerup", release);
      window.addEventListener("pointercancel", release);
      return () => {
        window.removeEventListener("pointerup", release);
        window.removeEventListener("pointercancel", release);
      };
    }, []);

    const handleTouchStart = useCallback((e: React.TouchEvent) => {
      touchStartYRef.current = e.touches[0]?.clientY ?? null;
    }, []);

    const handleTouchMove = useCallback(
      (e: React.TouchEvent) => {
        const el = containerRef.current;
        const start = touchStartYRef.current;
        const y = e.touches[0]?.clientY;
        if (start === null || y === undefined || !el) return;
        if (Math.abs(y - start) > TOUCH_SLOP_PX) noteInput();
        if (y - start > TOUCH_SLOP_PX) {
          // Finger dragged down pulls earlier turns back into view: reading back.
          if (el.scrollTop > 0) armAutoScroll(false);
        } else if (start - y > TOUCH_SLOP_PX && atTail(el)) {
          armAutoScroll(true);
        }
      },
      [armAutoScroll, noteInput],
    );

    // Jump to the tail and re-arm auto-scroll (button click, send, approval).
    const jumpToBottom = useCallback(() => {
      const el = containerRef.current;
      if (el) el.scrollTop = tailOffset(el);
      // Set state directly too: a programmatic scroll may not emit a scroll
      // event (e.g. already at the bottom), and the button must hide now.
      setIsAtBottom(true);
      setPinnedStart(null);
      armAutoScroll(true);
      // The reader asked for the tail. A token arriving now should move with
      // them, not wait out the window that keeps a scroll from being yanked.
      lastInputAtRef.current = Number.NEGATIVE_INFINITY;
      pointerDownRef.current = false;
    }, [armAutoScroll]);

    useImperativeHandle(ref, () => ({ enableAutoScroll: jumpToBottom }), [jumpToBottom]);

    /**
     * Pin the view to the tail, unless the reader is holding it.
     *
     * Writes `scrollTop` instead of calling `scrollIntoView` on a tail
     * sentinel: the offset is the one we just computed, it cannot scroll an
     * ancestor scroller out from under another panel, and it costs no element
     * lookup or layout read beyond the two the offset needs.
     */
    const followTail = useCallback(() => {
      const el = containerRef.current;
      if (!el || !autoScrollRef.current) return;
      // Mid-gesture, or just after one: the reader is in charge of the view.
      if (userIsDriving()) return;
      el.scrollTop = tailOffset(el);
      // The write above reports itself as a scroll event. Record the position
      // it reached so that event cannot be mistaken for the user's movement.
      observedTopRef.current = el.scrollTop;
    }, [userIsDriving]);

    // Content arriving (a token, a tool result) is the other half: follow it.
    useEffect(() => {
      followTail();
    }, [messages, followTail]);

    /**
     * Hold the reader's place across a reflow.
     *
     * Two things move the view when the transcript is laid out again: history
     * landing above the reader, and a box that grows while its content reflows
     * narrower. Both lift the message they are reading, and a box that took more
     * height than the reader had left above them leaves the browser nothing to
     * do but clamp the offset to the tail, which is the chat jumping to the
     * newest message when the window is maximised on another display.
     *
     * The offset is held as a share of the row's own height, so a long answer
     * that shrinks with the reflow keeps the reader inside it.
     */
    const holdPlace = useCallback(() => {
      const el = containerRef.current;
      const anchor = anchorRef.current;
      if (!el || !anchor || autoScrollRef.current) return;
      // The row is gone, so there is no place left to hold.
      if (!anchor.el.isConnected) {
        anchorRef.current = null;
        return;
      }
      const viewTop = el.getBoundingClientRect().top;
      const rect = anchor.el.getBoundingClientRect();
      const scale = anchor.height > 0 ? rect.height / anchor.height : 1;
      const offset = anchor.offset * scale;
      anchorRef.current = { el: anchor.el, offset, height: rect.height };
      const drift = rect.top - viewTop - offset;
      if (Math.abs(drift) < 1) return;
      el.scrollTop += drift;
      observedTopRef.current = el.scrollTop;
    }, []);

    const visibleGroups = windowStart > 0 ? groupedMessages.slice(windowStart) : groupedMessages;
    const hiddenMessageCount = useMemo(
      () =>
        groupedMessages
          .slice(0, windowStart)
          .reduce(
            (n, group) => n + (group.type === "assistant-group" ? group.messages.length : 1),
            0,
          ),
      [groupedMessages, windowStart],
    );

    // Everything held has been revealed, and the server has more.
    const canLoadEarlier = hiddenMessageCount === 0 && hasEarlier && !!onLoadEarlier;

    // Follow the tail whenever the transcript's *height* changes, not only
    // when a message arrives: a thinking block unfolding, a tool card
    // reporting live output, a code block reflowing when a panel is resized.
    // Those are exactly the growths a reader watching a run is pinned to, and
    // they explain most of the "it snapped back" reports. the message effect
    // above catches the rest.
    //
    // `hasTranscript` is a dependency because a chat fetches its messages after the
    // first render, and the transcript only exists once they arrive. An effect
    // that ran with null refs would leave the follow blind to every growth that
    // no message change reports.
    const hasTranscript = messages.length > 0;
    useEffect(() => {
      if (!hasTranscript) return;
      const content = contentRef.current;
      if (!content || typeof ResizeObserver === "undefined") return;
      const observer = new ResizeObserver(() => {
        holdPlace();
        followTail();
      });
      observer.observe(content);
      noteAnchor();
      return () => observer.disconnect();
    }, [hasTranscript, followTail, holdPlace, noteAnchor]);

    // The box resizes on its own too: the on-screen keyboard opens or closes,
    // the composer wraps another line, the panel next door is dragged wider.
    // The tail moves with it, so a followed view needs putting back, and a
    // reader's place moves with it just the same.
    useEffect(() => {
      if (!hasTranscript) return;
      const container = containerRef.current;
      if (!container || typeof ResizeObserver === "undefined") return;
      const observer = new ResizeObserver(() => {
        holdPlace();
        followTail();
      });
      observer.observe(container);
      return () => observer.disconnect();
    }, [hasTranscript, followTail, holdPlace]);

    if (messages.length === 0) {
      // While a generation is loading, never show the "Start a conversation"
      // empty state. even a brief flash reads as a broken UI (e.g. during a
      // race between a send and a DB reload, or while a queued message waits
      // for Pi to finish). Show the loading indicator instead.
      if (isLoading) {
        return (
          <div className="flex flex-1 items-center justify-center">
            <div className="text-muted-foreground flex items-center gap-2">
              <Spinner className="h-4 w-4" />
              <span className="text-sm">
                {activeTool?.name ? (
                  <>
                    Running <span className="font-medium">{activeTool.name}</span>...
                  </>
                ) : (
                  "Thinking..."
                )}
              </span>
            </div>
          </div>
        );
      }

      return (
        <div className="flex flex-1 items-center justify-center">
          <ChatWelcome />
        </div>
      );
    }

    // Check if the last message is a streaming message (streaming-* IDs)
    const lastMsg = messages[messages.length - 1];
    const isStreaming = isLoading && lastMsg?.role === "assistant" && isStreamingMessage(lastMsg);

    // The run in flight, if any: the last assistant group while a response is
    // still coming. Deliberately group-scoped and not derived from a streaming
    // message id. a turn keeps running while its tools do, and its message is
    // saved (losing the `streaming-` id) before those tools ever report back.
    const busyGroupKey = isLoading ? lastAssistantGroupId(visibleGroups) : null;

    return (
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={containerRef}
          data-transcript
          className="flex-1 overflow-y-auto"
          onScroll={handleScroll}
          onWheel={handleWheel}
          onPointerDown={handlePointerDown}
          onKeyDown={handleKeyDown}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
        >
          <div
            ref={contentRef}
            /* The list holds the reader's place itself; see `holdPlace`. */
            className="space-y-4 px-3 py-3 [overflow-anchor:none] md:space-y-6 md:px-6 md:py-6"
          >
            {(hiddenMessageCount > 0 || canLoadEarlier) && (
              <div data-earlier-control className="flex justify-center">
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-muted-foreground hover:text-foreground text-xs"
                  onClick={() => {
                    if (canLoadEarlier) {
                      // Reading back: the page lands above what is held, the
                      // whole of it belongs in the window, and the follow has
                      // to let go or it would snap straight back to the tail.
                      armAutoScroll(false);
                      setIsAtBottom(false);
                      setRevealedFrom(0);
                      setPinnedStart(null);
                      onLoadEarlier?.();
                      return;
                    }
                    setRevealedFrom(revealStartFor(windowTurns, windowStart));
                  }}
                >
                  <History className="mr-1.5 h-3.5 w-3.5" />
                  {canLoadEarlier ? (
                    "Show earlier messages"
                  ) : (
                    <>
                      Show {hiddenMessageCount} earlier{" "}
                      {hiddenMessageCount === 1 ? "message" : "messages"}
                    </>
                  )}
                </Button>
              </div>
            )}
            {visibleGroups.map((group, index) =>
              group.type === "compaction" ? (
                <CompactionMessage
                  key={group.message.id}
                  message={group.message}
                  isCompacting={isCompacting ?? false}
                />
              ) : group.type === "user" ? (
                <UserMessageItem
                  key={group.message.id}
                  message={group.message}
                  viewerId={viewerId}
                  canFollowSender={sameSenderAsPrevious(visibleGroups, index)}
                  {...(onEditMessage && canEditMessage(group.message, viewerId, isOwner)
                    ? { onEdit: onEditMessage }
                    : {})}
                />
              ) : group.type === "notice" ? (
                <ChatNotice key={group.message.id} text={group.message.content} />
              ) : (
                /* Keyed by the turn's root message: a positional key would remount
               every group whenever the window slides. */
                <AssistantGroup
                  key={messageKey(group.messages[0]!)}
                  messages={group.messages}
                  compactActivity={compactActivity}
                  isBusy={busyGroupKey !== null && group.messages[0]!.id === busyGroupKey}
                  {...(onForkMessage && { onFork: onForkMessage })}
                />
              ),
            )}

            {/* Inline tool approval requests */}
            {pendingApprovals.length > 0 && sessionId && (
              <div className="space-y-2">
                {pendingApprovals.map((approval) => (
                  <ApprovalMessage
                    key={approval.toolCallId}
                    sessionId={sessionId}
                    approval={approval}
                    onResolved={onApprovalResolved ?? (() => {})}
                    canManage={canManage}
                  />
                ))}
              </div>
            )}

            {/* Waiting on the LLM or a tool result needs no indicator of its
              own. the composer's stop button spins while the run is in
              flight. The retry notice is kept: a failing provider call is the
              one state the spinner can't tell. */}
            {isLoading && !isStreaming && retry && (
              <div className="text-muted-foreground flex items-center gap-2">
                <AlertTriangle className="text-destructive h-4 w-4 shrink-0" />
                <span className="min-w-0 text-sm break-words">
                  <span className="text-destructive font-medium">
                    Something went wrong with the AI service
                  </span>{" "}
                  <span>
                    {formatProviderError(retry.errorMessage).message}. retrying ({retry.attempt} of{" "}
                    {retry.maxAttempts})...
                  </span>
                </span>
              </div>
            )}
          </div>

          {onQuoteSelection && (
            <SelectionQuoteButton
              containerRef={containerRef}
              onQuote={onQuoteSelection}
              version={selectionVersion}
            />
          )}
        </div>

        {/* Jump to the tail. pinned to the message window, visible only while
          reading earlier turns */}
        <Button
          type="button"
          size="icon"
          variant="outline"
          aria-label="Jump to the latest message"
          aria-hidden={isAtBottom}
          tabIndex={isAtBottom ? -1 : 0}
          title="Jump to the latest message"
          onClick={jumpToBottom}
          className={cn(
            "absolute right-3 bottom-3 z-10 h-8 w-8 transition-opacity duration-150 md:right-4 md:bottom-4",
            isAtBottom ? "pointer-events-none opacity-0" : "opacity-100",
          )}
        >
          <ChevronDown className="h-4 w-4" />
        </Button>
      </div>
    );
  }),
);

/** A message's sender, when a shared chat attributes it to another account. */
function otherSender(
  message: Message,
  viewerId: string | null | undefined,
): ChatParticipant | null {
  const sender = message.sender ?? null;
  if (!sender || !viewerId || sender.id === viewerId) return null;
  return sender;
}

/** Editing is the speaker's own, and a sender-less message is the owner's. */
function canEditMessage(
  message: Message,
  viewerId: string | null | undefined,
  isOwner: boolean,
): boolean {
  const sender = message.sender ?? null;
  if (!sender) return isOwner;
  return sender.id === viewerId;
}

/** Two user turns in a row from the same person share one name line. */
function sameSenderAsPrevious(groups: readonly MessageGroup[], index: number): boolean {
  const current = groups[index];
  const previous = index > 0 ? groups[index - 1] : undefined;
  if (current?.type !== "user" || previous?.type !== "user") return false;
  const sender = current.message.sender;
  if (!sender) return false;
  return previous.message.sender?.id === sender.id;
}

function UserMessageItem({
  message,
  onEdit,
  viewerId,
  canFollowSender = false,
}: {
  message: Message;
  onEdit?: (messageId: string, newContent: string) => Promise<void>;
  /** The signed-in account, whose messages stay right-aligned. */
  viewerId?: string | null | undefined;
  /** The name line was already drawn for the message above. */
  canFollowSender?: boolean;
}) {
  const [isEditing, setIsEditing] = useState(false);
  const [editDraft, setEditDraft] = useState(message.content);
  const [isSaving, setIsSaving] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const startEditing = useCallback(() => {
    setEditDraft(message.content);
    setIsEditing(true);
  }, [message.content]);

  const cancelEditing = useCallback(() => {
    setIsEditing(false);
    setEditDraft(message.content);
  }, [message.content]);

  const saveEditing = useCallback(async () => {
    if (!editDraft.trim() || !onEdit) return;
    setIsSaving(true);
    try {
      await onEdit(message.id, editDraft.trim());
      setIsEditing(false);
    } catch (err) {
      // The draft stays on screen so the edit is not lost.
      console.error("Failed to save the edited message:", err);
    } finally {
      setIsSaving(false);
    }
  }, [message.id, editDraft, onEdit]);

  const handleEditKeyDown = (e: React.KeyboardEvent) => {
    if (isSendKey(e)) {
      e.preventDefault();
      saveEditing();
    } else if (e.key === "Escape") {
      cancelEditing();
    }
  };

  const autoResize = () => {
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
      textareaRef.current.style.height = Math.min(textareaRef.current.scrollHeight, 200) + "px";
    }
  };

  // Focus and resize textarea when entering edit mode
  useEffect(() => {
    if (isEditing && textareaRef.current) {
      textareaRef.current.focus();
      autoResize();
    }
  }, [isEditing]);

  // Real attachments are served via API route; temp ones (optimistic, still
  // in flight) have no object URL we can reconstruct, so they render muted.
  const attachmentViews: AttachmentView[] =
    message.attachments?.map((att) => ({
      att,
      isImage: att.mimeType.startsWith("image/"),
      url: att.storageId.startsWith("temp-") ? undefined : `/api/chat/attachments/${att.storageId}`,
    })) ?? [];

  // The server appends a file-reference line per attachment so the model can
  // find the file. redundant here, since the attachments render on their own.
  const displayContent = message.attachments?.length
    ? stripAttachmentPromptText(message.content)
    : message.content;

  const sender = otherSender(message, viewerId);
  const timestamp = new Date(message.createdAt).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });

  // Another account's turn reads like a group chat: name and avatar above the
  // bubble, aligned with the agent's answers.
  if (sender) {
    return (
      <div className="group/message flex min-w-0 flex-col items-start gap-2">
        {!canFollowSender && (
          <div className="flex max-w-full min-w-0 items-center gap-1.5">
            <ParticipantAvatar participant={sender} className="size-4 shrink-0" />
            <span className="text-muted-foreground truncate text-xs font-medium">
              {sender.name}
            </span>
          </div>
        )}
        <div className="max-w-full min-w-0 space-y-2 md:max-w-[85%]">
          <MessageAttachments views={attachmentViews} />
          {displayContent && <MarkdownBubble content={displayContent} hardBreaks />}
          <div className="flex items-center gap-2 text-xs">
            <span className="text-muted-foreground">{timestamp}</span>
          </div>
        </div>
      </div>
    );
  }

  if (isEditing) {
    return (
      <div className="flex flex-row-reverse gap-3">
        {/* Avatar is desktop-only. alignment (right = user) already identifies the speaker on mobile */}
        <UserAvatar className="bg-secondary hidden h-8 w-8 shrink-0 md:flex" />
        <div className="max-w-full min-w-0 space-y-2 md:max-w-[85%]">
          {/* Attachments (read-only during edit) */}
          <MessageAttachments views={attachmentViews} />

          {/* Edit textarea */}
          <div className="bg-muted border-border rounded-2xl border px-4 py-3">
            <Textarea
              ref={textareaRef}
              value={editDraft}
              onChange={(e) => {
                setEditDraft(e.target.value);
                autoResize();
              }}
              onKeyDown={handleEditKeyDown}
              className="min-h-[40px] resize-none border-0 bg-transparent p-0 shadow-none focus-visible:ring-0"
              rows={1}
              disabled={isSaving}
            />
          </div>

          {/* Edit actions */}
          <div className="flex items-center justify-end gap-2">
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={cancelEditing}
              disabled={isSaving}
            >
              <X className="mr-1 h-3 w-3" />
              Cancel
            </Button>
            <Button
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={saveEditing}
              disabled={!editDraft.trim() || isSaving}
            >
              {isSaving ? (
                <Spinner className="mr-1 h-3 w-3" />
              ) : (
                <CheckCircle className="mr-1 h-3 w-3" />
              )}
              Save
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="group/message flex flex-row-reverse gap-3">
      {/* Avatar is desktop-only. alignment (right = user) already identifies the speaker on mobile */}
      <UserAvatar className="bg-secondary hidden h-8 w-8 shrink-0 md:flex" />
      <div className="max-w-full min-w-0 space-y-2 md:max-w-[85%]">
        {/* Attachments */}
        <MessageAttachments views={attachmentViews} />

        {/* Text content (only when there's text) */}
        {displayContent && <MarkdownBubble content={displayContent} hardBreaks />}
        {/* Timestamp + edit button */}
        <div className="flex items-center justify-end gap-2 text-xs">
          <span className="text-muted-foreground">{timestamp}</span>
          {onEdit && (
            <button
              onClick={startEditing}
              className="text-muted-foreground hover:text-foreground opacity-0 transition-opacity group-focus-within/message:opacity-70 group-hover/message:opacity-70 any-pointer-coarse:opacity-70"
              aria-label="Edit message"
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

interface AttachmentView {
  att: AttachmentData;
  isImage: boolean;
  url: string | undefined;
}

/** A message's attachments: images in the lightbox, anything else as a chip. */
function MessageAttachments({ views }: { views: readonly AttachmentView[] }) {
  if (views.length === 0) return null;

  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {views.map(({ att, isImage, url }) =>
        isImage ? (
          url ? (
            <LightboxImage
              key={att.id}
              src={url}
              alt={att.fileName}
              wrapperClassName="max-w-[60%]"
              className="ring-border/50 h-24 w-auto rounded-xl object-cover ring-1"
            />
          ) : (
            <div
              key={att.id}
              className="bg-muted/50 text-muted-foreground flex h-24 w-32 items-center justify-center rounded-xl text-xs"
            >
              {att.fileName}
            </div>
          )
        ) : (
          <AttachmentChip key={att.id} attachment={att} url={url} />
        ),
      )}
    </div>
  );
}

/**
 * Non-image attachment rendered as a compact chip. Real attachments download
 * their file; temp (in-flight) ones render muted without a control.
 */
function AttachmentChip({
  attachment,
  url,
}: {
  attachment: AttachmentData;
  url: string | undefined;
}) {
  const Icon = attachment.mimeType.startsWith("text/") ? FileText : FileIcon;
  const chip = (
    <>
      <div className="bg-muted/50 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg">
        <Icon className="text-muted-foreground h-4 w-4" />
      </div>
      <div className="min-w-0">
        <p className="max-w-[140px] truncate text-xs font-medium md:max-w-[200px]">
          {attachment.fileName}
        </p>
        <p className="text-muted-foreground text-[11px]">{formatFileSize(attachment.size)}</p>
      </div>
    </>
  );

  if (!url) {
    return (
      <div className="border-border/30 bg-muted/50 flex items-center gap-2 rounded-xl border px-2.5 py-1.5 opacity-70">
        {chip}
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => void downloadFile(url)}
      aria-label={`Download ${attachment.fileName}`}
      className="border-border/30 bg-muted/50 hover:bg-accent/60 flex items-center gap-2 rounded-xl border px-2.5 py-1.5 transition-colors"
    >
      {chip}
    </button>
  );
}

/** The last assistant group of a transcript. the turn a run is working on. */
function lastAssistantGroupId(groups: readonly MessageGroup[]): string | null {
  for (let i = groups.length - 1; i >= 0; i--) {
    const group = groups[i]!;
    if (group.type === "assistant-group") return group.messages[0]?.id ?? null;
  }
  return null;
}

/** One step's prose: the answer bubble, a provider error, or the busy spinner. */
const AssistantMessageBody = memo(function AssistantMessageBody({
  message,
  isStreaming,
  hug,
}: {
  message: Message;
  isStreaming: boolean;
  /**
   * The column this sits in has a definite width, so the bubble has to hug its
   * own text. only the condensed transcript stretches its column (see
   * `AssistantGroup`), and there the prose would otherwise span the full line.
   */
  hug?: boolean;
}) {
  // Hugging, but never past the column when the prose is long.
  const bubble = hug ? "w-fit max-w-full" : "";

  return (
    <>
      {/* Message bubble (only when there's text) */}
      {message.content && (
        <MarkdownBubble content={message.content} streaming={isStreaming} className={bubble} />
      )}

      {/* Provider error (failed turn) */}
      {message.errorMessage && <ProviderErrorNotice error={message.errorMessage} />}

      {/* Streaming indicator for empty current turn */}
      {!message.content && !message.errorMessage && isStreaming && (
        <div
          className={`bg-muted border-border flex items-center gap-1 rounded-2xl border px-4 py-3 ${bubble}`}
        >
          <Spinner className="text-muted-foreground h-4 w-4" label="Writing the answer" />
        </div>
      )}
    </>
  );
});

/** A call whose args are still being written or whose tool is still running. */
const isCallInFlight = (call: ToolCallData) =>
  call.status === "pending" || call.status === "running";

/** The message is still in its reasoning phase: no call in flight, no prose yet. */
const isThinkingNow = (message: Message) =>
  !message.content?.trim() && !(message.toolCalls?.some(isCallInFlight) ?? false);

/** Whether two group message lists hold the same message objects. */
const sameMessages = (a: readonly Message[], b: readonly Message[]) =>
  a.length === b.length && a.every((message, index) => message === b[index]);

/** The quiet icon actions under a turn, shown on hover or on a touch screen. */
const TURN_ACTION =
  "text-muted-foreground hover:text-foreground opacity-0 transition-opacity group-focus-within/message:opacity-70 group-hover/message:opacity-70 any-pointer-coarse:opacity-70";

/**
 * Renders a group of assistant turns as a single visual unit:
 * one avatar, all turns' content flowing naturally, one timestamp at bottom.
 *
 * `compactActivity` replaces the per-step transcript. a thinking block and a
 * tool card for every step the turn took. with one condensed line each. See
 * `CompactActivity`.
 */
function AssistantGroupImpl({
  messages,
  isBusy,
  compactActivity,
  onFork,
}: {
  messages: Message[];
  /** The run is still working on this group. see `busyGroupKey`. */
  isBusy: boolean;
  compactActivity: boolean;
  onFork?: (messageId: string) => void;
}) {
  const [expandedThinking, setExpandedThinking] = useState<Set<string>>(new Set());
  // Where the reader unfolded the run. A coder turn runs hundreds of steps, each
  // its own card and bubble, so the oldest of them fold away behind a control;
  // holding the unfold here keeps a step they opened on screen as more arrive.
  const [openedAt, setOpenedAt] = useState<number | null>(null);

  const toggleThinking = (key: string) => {
    setExpandedThinking((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  // Filter out turns with no content at all. An errored turn is kept even when
  // it is empty. the error notice is the only thing there is to show.
  const visibleMessages = useMemo(
    () =>
      messages
        .map(dropBlankText)
        .filter(
          (m) =>
            m.content || m.thinking || m.errorMessage || (m.toolCalls && m.toolCalls.length > 0),
        ),
    [messages],
  );

  if (visibleMessages.length === 0) {
    return null;
  }

  // Use the last message's timestamp
  const timestamp = visibleMessages[visibleMessages.length - 1]?.createdAt;

  // Combined response text for the copy button (empty when no turn has text)
  const copyText = getAssistantCopyText(visibleMessages);

  // A turn still being streamed has no row to cut the fork at.
  const forkTarget = messages.findLast((message) => !isStreamingMessage(message))?.id;

  // The steps the step-by-step transcript renders: the newest window's worth,
  // or everything from where the reader unfolded it. The condensed one folds a
  // run into a line each, so it reads every step whether or not they are
  // unfolded.
  const foldStart = compactActivity ? 0 : stepWindowStart(visibleMessages.length, openedAt);
  const shownMessages = visibleMessages.slice(foldStart);
  const foldedSteps = foldStart;

  // The turn the run is working on, if any. Held as the turn's render key,
  // like the steps it is matched against.
  const lastTurn = visibleMessages[visibleMessages.length - 1];
  const activeTurn = isBusy && lastTurn ? messageKey(lastTurn) : null;
  const isActiveTurn = (message: Message) => messageKey(message) === activeTurn;

  // Each row spins only while its own work is in flight: the thinking row
  // while the model reasons, the tools row while a call is in flight.
  const activeMessage = activeTurn ? lastTurn : undefined;
  const activeWorking = activeMessage?.toolCalls?.some(isCallInFlight) ?? false;
  const activeThinking = !!activeMessage && isThinkingNow(activeMessage);

  return (
    <div className="group/message flex gap-3">
      {/* Single avatar for the entire group. desktop-only, saves ~44px per group on mobile */}
      <AgentAvatar
        className="bg-secondary hidden h-8 w-8 shrink-0 rounded-full md:flex"
        markClassName="h-4 w-4"
      />

      {/* All turns' content flowing naturally. With the condensed transcript
          the column claims its whole line instead of shrinking to fit: a
          shrink-to-fit column is as wide as its widest child, so every token
          of the newest reasoning widened both summary cards and the next step
          snapped them back. */}
      <div
        data-transcript-column
        className={`max-w-full min-w-0 space-y-2 md:max-w-[85%] ${compactActivity ? "flex-1" : ""}`}
      >
        {compactActivity ? (
          compactBlocks(visibleMessages, splitToolCalls).map((block) =>
            block.kind === "activity" ? (
              <CompactActivity
                key={block.key}
                reasoning={block.steps.flatMap((step) => (step.thinking ? [step.thinking] : []))}
                toolCalls={block.steps.flatMap((step) => step.work)}
                isThinking={block.steps.some((step) => step.id === activeTurn) && activeThinking}
                isWorking={block.steps.some((step) => step.id === activeTurn) && activeWorking}
                renderCall={ToolCallView}
                markOf={toolMark}
              />
            ) : block.kind === "attachments" ? (
              <ToolCallGroup key={block.key} toolCalls={block.toolCalls} />
            ) : (
              <AssistantMessageBody
                key={block.key}
                message={block.message}
                isStreaming={isActiveTurn(block.message)}
                hug
              />
            ),
          )
        ) : (
          <>
            {foldedSteps > 0 && (
              <div>
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-muted-foreground hover:text-foreground text-xs"
                  onClick={() => setOpenedAt(Math.max(0, foldStart - STEP_REVEAL_ROWS))}
                >
                  <History className="mr-1.5 h-3.5 w-3.5" />
                  Show {foldedSteps} earlier {foldedSteps === 1 ? "step" : "steps"}
                </Button>
              </div>
            )}
            {shownMessages.map((message) => (
              <div key={messageKey(message)}>
                {/* Thinking block */}
                {message.thinking && (
                  <Collapsible
                    open={expandedThinking.has(messageKey(message))}
                    onOpenChange={() => toggleThinking(messageKey(message))}
                  >
                    <div className="bg-muted border-border rounded-xl border">
                      <CollapsibleTrigger className="flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left">
                        {expandedThinking.has(messageKey(message)) ? (
                          <ChevronDown className="text-muted-foreground h-3 w-3 shrink-0" />
                        ) : (
                          <ChevronRight className="text-muted-foreground h-3 w-3 shrink-0" />
                        )}
                        <Lightbulb className="text-muted-foreground h-3.5 w-3.5 shrink-0" />
                        <span className="text-muted-foreground shrink-0 text-xs font-medium whitespace-nowrap">
                          {isActiveTurn(message) ? "Thinking..." : "Thought process"}
                        </span>
                        {isActiveTurn(message) && isThinkingNow(message) && (
                          <Spinner className="text-muted-foreground h-3 w-3 shrink-0" />
                        )}
                        {!expandedThinking.has(messageKey(message)) &&
                          message.thinking.length > 60 && (
                            <span className="text-muted-foreground/60 min-w-0 flex-1 truncate text-xs">
                              {message.thinking.slice(0, 60).trim()}...
                            </span>
                          )}
                      </CollapsibleTrigger>

                      <CollapsibleContent>
                        <div className="border-border/30 border-t px-3 py-2">
                          <pre className="text-muted-foreground bg-muted rounded-lg p-3 text-xs leading-relaxed whitespace-pre-wrap">
                            {message.thinking}
                          </pre>
                        </div>
                      </CollapsibleContent>
                    </div>
                  </Collapsible>
                )}

                <AssistantMessageBody message={message} isStreaming={isActiveTurn(message)} />

                {/* Tool calls. the turn's work collapses, its shared files do not */}
                {message.toolCalls && message.toolCalls.length > 0 && (
                  <ToolCallGroup toolCalls={message.toolCalls} />
                )}
              </div>
            ))}
          </>
        )}

        {/* Single timestamp, copy and branch actions for the group */}
        {timestamp && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <MessageStats turns={messages.map((message) => message.stats)} createdAt={timestamp} />
            {copyText && (
              <CopyButton text={copyText} label="Copy response" className={TURN_ACTION} />
            )}
            {onFork && forkTarget && (
              <button
                type="button"
                onClick={() => onFork(forkTarget)}
                className={TURN_ACTION}
                aria-label="Branch from here"
                title="Branch from here"
              >
                <GitBranch className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Memoized on what a group renders: `groupMessages` rebuilds every group's
 * message list whenever one message changes, so a token in the newest turn
 * would otherwise re-render every card in the window. The message objects of
 * a settled turn keep their identity, which is what the comparison reads.
 */
const AssistantGroup = memo(
  AssistantGroupImpl,
  (prev, next) =>
    prev.compactActivity === next.compactActivity &&
    prev.isBusy === next.isBusy &&
    prev.onFork === next.onFork &&
    sameMessages(prev.messages, next.messages),
);
