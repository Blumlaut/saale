// @vitest-environment jsdom
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import type { Dispatch, SetStateAction } from "react";
import { wireStreamListeners } from "@/components/chat/use-chat-stream";
import { FILES_CHANGED_EVENT } from "@/lib/files/events";
import type { ApprovalData, Message, PluginDialogData } from "@/components/chat/types";

/**
 * `tool_end` carries the tool name so the UI can react to specific tools —
 * the chat header refreshes its linked-watchers list the moment a watcher
 * tool finishes, without a navigation. These tests pin that wiring: the
 * callback fires with the right name and stays quiet when the payload has
 * no name (older buffered events).
 */

class FakeEventSource {
  listeners = new Map<string, EventListener[]>();
  onerror: ((event?: unknown) => void) | null = null;
  /** OPEN, until a test says the browser gave up. */
  readyState = 1;

  addEventListener(type: string, listener: EventListener) {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  emit(type: string, data: unknown) {
    const payload = { data: typeof data === "string" ? data : JSON.stringify(data) };
    for (const listener of this.listeners.get(type) ?? []) {
      listener(payload as unknown as Event);
    }
  }
}

function wire(
  onToolEnd?: (toolName: string) => void,
  onConnectionLost?: () => void,
  onPluginNotice?: (notice: { message: string; type: "info" | "warning" | "error" }) => void,
) {
  const eventSource = new FakeEventSource();
  const opts = {
    eventSource: eventSource as unknown as EventSource,
    rootMessageIdRef: { current: null },
    sessionId: "session-a",
    eventSourceRef: { current: eventSource } as unknown as { current: EventSource | null },
    setMessages: vi.fn(),
    setIsLoading: vi.fn(),
    setPendingApprovals: vi.fn() as Dispatch<SetStateAction<ApprovalData[]>>,
    setPluginDialogs: vi.fn() as Dispatch<SetStateAction<PluginDialogData[]>>,
    markDone: vi.fn(),
    onReload: vi.fn(),
    ...(onToolEnd ? { onToolEnd } : {}),
    ...(onConnectionLost ? { onConnectionLost } : {}),
    ...(onPluginNotice ? { onPluginNotice } : {}),
  };
  wireStreamListeners(opts);
  return { ...opts, eventSource };
}

describe("wireStreamListeners chat_notice", () => {
  it("shows app notices through the same callback as plugin notices", () => {
    const onPluginNotice = vi.fn();
    const { eventSource } = wire(undefined, undefined, onPluginNotice);

    eventSource.emit("chat_notice", {
      message: "The attached image was not sent because this model is marked as text-only.",
      type: "warning",
    });

    expect(onPluginNotice).toHaveBeenCalledWith({
      message: "The attached image was not sent because this model is marked as text-only.",
      type: "warning",
    });
  });
});

describe("wireStreamListeners tool_end", () => {
  it("passes the tool name to onToolEnd when a tool call finishes", () => {
    const onToolEnd = vi.fn();
    const { eventSource } = wire(onToolEnd);

    eventSource.emit("tool_end", {
      turnId: "turn-1",
      toolCallId: "call-1",
      toolName: "automation_create",
      result: "ok",
    });

    expect(onToolEnd).toHaveBeenCalledTimes(1);
    expect(onToolEnd).toHaveBeenCalledWith("automation_create");
  });

  it("does not call onToolEnd when the payload has no tool name", () => {
    const onToolEnd = vi.fn();
    const { eventSource } = wire(onToolEnd);

    eventSource.emit("tool_end", {
      turnId: "turn-1",
      toolCallId: "call-1",
      result: "ok",
    });

    expect(onToolEnd).not.toHaveBeenCalled();
  });

  it("does not throw when onToolEnd is not provided", () => {
    const { eventSource } = wire();

    expect(() =>
      eventSource.emit("tool_end", {
        turnId: "turn-1",
        toolCallId: "call-1",
        toolName: "watcher_delete",
        result: "ok",
      }),
    ).not.toThrow();
  });

  it("still updates messages when onToolEnd is provided", () => {
    const onToolEnd = vi.fn();
    const { eventSource, setMessages } = wire(onToolEnd);

    eventSource.emit("tool_end", {
      turnId: "turn-1",
      toolCallId: "call-1",
      toolName: "watcher_update",
      result: "ok",
    });

    expect(setMessages).toHaveBeenCalledTimes(1);
    expect(onToolEnd).toHaveBeenCalledWith("watcher_update");
  });
});

describe("wireStreamListeners files-changed broadcast", () => {
  it("coalesces a turn's writing tools into one broadcast at turn_end", () => {
    const heard = vi.fn();
    window.addEventListener(FILES_CHANGED_EVENT, heard);
    try {
      const { eventSource } = wire();

      eventSource.emit("tool_end", {
        turnId: "turn-1",
        toolCallId: "call-1",
        toolName: "write",
        result: "ok",
      });
      eventSource.emit("tool_end", {
        turnId: "turn-1",
        toolCallId: "call-2",
        toolName: "edit",
        result: "ok",
      });
      eventSource.emit("tool_end", {
        turnId: "turn-1",
        toolCallId: "call-3",
        toolName: "read",
        result: "ok",
      });
      expect(heard).not.toHaveBeenCalled();

      eventSource.emit("turn_end", { turnId: "turn-1", text: "done" });
      expect(heard).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(FILES_CHANGED_EVENT, heard);
    }
  });

  it("stays quiet at turn_end when the turn wrote nothing", () => {
    const heard = vi.fn();
    window.addEventListener(FILES_CHANGED_EVENT, heard);
    try {
      const { eventSource } = wire();

      eventSource.emit("tool_end", {
        turnId: "turn-1",
        toolCallId: "call-1",
        toolName: "read",
        result: "ok",
      });
      eventSource.emit("turn_end", { turnId: "turn-1", text: "done" });

      expect(heard).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener(FILES_CHANGED_EVENT, heard);
    }
  });
});

describe("wireStreamListeners connection loss", () => {
  it("reports a source the browser stopped retrying", () => {
    const onConnectionLost = vi.fn();
    const { eventSource } = wire(undefined, onConnectionLost);

    // A retry that got a non-200 leaves the source CLOSED, not reconnecting.
    eventSource.readyState = 2;
    eventSource.onerror?.();

    expect(onConnectionLost).toHaveBeenCalledTimes(1);
  });

  it("leaves a connection the browser is still retrying to the browser", () => {
    const onConnectionLost = vi.fn();
    const { eventSource } = wire(undefined, onConnectionLost);

    eventSource.readyState = 0; // CONNECTING
    eventSource.onerror?.();

    expect(onConnectionLost).not.toHaveBeenCalled();
  });
});

describe("wireStreamListeners tool_pending", () => {
  it("renders a call the model is still writing arguments for", () => {
    const { eventSource, setMessages, setIsLoading } = wire();

    eventSource.emit("tool_pending", {
      turnId: "turn-1",
      toolCallId: "call-1",
      toolName: "bash",
      args: { command: "git" },
    });

    // The turn is alive even though nothing is executing yet.
    expect(setIsLoading).toHaveBeenCalledWith(true);

    const update = setMessages.mock.calls[0]![0] as (prev: Message[]) => Message[];
    const messages = update([]);
    expect(messages[0]!.toolCalls).toEqual([
      { id: "call-1", name: "bash", args: { command: "git" }, status: "pending" },
    ]);
  });
});

/**
 * Message-state updates are coalesced per frame. A provider emits cumulative
 * token/thinking/tool-output events far faster than a screen refreshes, and a
 * render per event left the main thread with no frame to spare: scrolling the
 * transcript mid-run felt stuck.
 */
describe("wireStreamListeners coalescing", () => {
  /**
   * Let the queued update apply. The runner has no animation frames, so the
   * batch flushes on its fallback timer.
   */
  const nextFrame = () => vi.advanceTimersByTimeAsync(16);

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  interface Row {
    id: string;
    content?: string;
    thinking?: string;
  }
  type Updater = (prev: Row[]) => Row[];

  function applyUpdaters(setMessages: ReturnType<typeof vi.fn>): Row[] {
    return setMessages.mock.calls.reduce(
      (messages: Row[], call) => (call[0] as Updater)(messages),
      [] as Row[],
    );
  }

  it("applies a burst of live events as one state update per frame", async () => {
    const { eventSource, setMessages } = wire();

    eventSource.emit("token", { turnId: "turn-1", text: "a" });
    eventSource.emit("token", { turnId: "turn-1", text: "ab" });
    eventSource.emit("thinking", { turnId: "turn-1", thinking: "hmm" });
    expect(setMessages).not.toHaveBeenCalled();

    await nextFrame();

    expect(setMessages).toHaveBeenCalledTimes(1);
    const [message] = applyUpdaters(setMessages);
    // Cumulative payloads: the newest text is the whole bubble.
    expect(message?.content).toBe("ab");
    expect(message?.thinking).toBe("hmm");
  });

  it("applies a structural event immediately, after what was queued before it", () => {
    const { eventSource, setMessages } = wire();

    eventSource.emit("token", { turnId: "turn-1", text: "half an ans" });
    eventSource.emit("turn_end", { turnId: "turn-1", text: "half an answer" });

    // No frame needed: the run moved on, so the pending token lands first.
    expect(setMessages).toHaveBeenCalledTimes(1);
    const [message] = applyUpdaters(setMessages);
    expect(message?.content).toBe("half an answer");
  });

  it("lands a queued token on the row the turn was just saved as", async () => {
    const { eventSource, setMessages } = wire();

    eventSource.emit("turn_start", { turnId: "turn-1" });
    eventSource.emit("message_saved", { turnId: "turn-1", messageId: "row-1" });
    // Queued after `message_saved` renamed the turn: the token must patch that
    // row rather than add a second bubble for the same turn.
    eventSource.emit("token", { turnId: "turn-1", text: "more" });
    await nextFrame();

    const messages = applyUpdaters(setMessages);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.id).toBe("row-1");
    expect(messages[0]?.content).toBe("more");
  });

  it("applies a burst of streamed chunks in order, as one update", async () => {
    const { eventSource, setMessages } = wire();

    eventSource.emit("thinking", { turnId: "turn-1", thinking: "" });
    eventSource.emit("thinking_delta", { turnId: "turn-1", delta: "hm", offset: 0 });
    eventSource.emit("thinking_delta", { turnId: "turn-1", delta: "m", offset: 2 });
    eventSource.emit("token_delta", { turnId: "turn-1", delta: "hi", offset: 0 });
    eventSource.emit("token_delta", { turnId: "turn-1", delta: " there", offset: 2 });

    await nextFrame();

    expect(setMessages).toHaveBeenCalledTimes(1);
    const [message] = applyUpdaters(setMessages);
    expect(message?.thinking).toBe("hmm");
    expect(message?.content).toBe("hi there");
  });

  it("keeps a chunk the browser cannot continue from out of the text", async () => {
    const { eventSource, setMessages } = wire();

    eventSource.emit("token_delta", { turnId: "turn-1", delta: "one", offset: 0 });
    // A reconnect that lost the middle of the block: the chunk starts past what
    // this client has, so appending it would splice the text together wrong.
    eventSource.emit("token_delta", { turnId: "turn-1", delta: "three", offset: 8 });
    await nextFrame();

    const [message] = applyUpdaters(setMessages);
    expect(message?.content).toBe("one");
  });
});

describe("wireStreamListeners plugin dialogs", () => {
  const dialog: PluginDialogData = {
    id: "dialog-1",
    kind: "select",
    title: "Which parts?",
    message: null,
    options: ["Tests"],
    placeholder: null,
    prefill: null,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };

  /** The queue after every updater the handlers queued, in order. */
  function queue(
    setPluginDialogs: Dispatch<SetStateAction<PluginDialogData[]>>,
  ): PluginDialogData[] {
    const calls = (setPluginDialogs as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    return calls.reduce(
      (dialogs: PluginDialogData[], call) =>
        (call[0] as (prev: PluginDialogData[]) => PluginDialogData[])(dialogs),
      [] as PluginDialogData[],
    );
  }

  it("queues a dialog once, however often the replay sends it", () => {
    const { eventSource, setPluginDialogs } = wire();

    eventSource.emit("plugin_ui_request", dialog);
    eventSource.emit("plugin_ui_request", dialog);

    expect(queue(setPluginDialogs).map((queued) => queued.id)).toEqual(["dialog-1"]);
  });

  it("drops a dialog an answer settled, wherever it was answered", () => {
    const { eventSource, setPluginDialogs } = wire();

    eventSource.emit("plugin_ui_request", dialog);
    eventSource.emit("plugin_ui_resolved", { id: "dialog-1", response: { value: "Tests" } });

    expect(queue(setPluginDialogs)).toEqual([]);
  });

  it("replaces the queue with the server's snapshot", () => {
    const { eventSource, setPluginDialogs } = wire();

    // A reconnect replays the question it already answered, then the snapshot
    // says only the newer one is still waiting.
    eventSource.emit("plugin_ui_request", dialog);
    eventSource.emit("plugin_ui_snapshot", { dialogs: [{ ...dialog, id: "dialog-2" }] });

    expect(queue(setPluginDialogs).map((queued) => queued.id)).toEqual(["dialog-2"]);
  });
});

describe("wireStreamListeners approvals", () => {
  const expiresAt = new Date(Date.now() + 60_000).toISOString();
  const approval = (overrides: Partial<ApprovalData>): ApprovalData => ({
    toolCallId: "tc-1",
    toolName: "bash",
    args: { command: "npm test" },
    expiresAt,
    ...overrides,
  });

  /** The approvals left after every updater the handlers queued, in order. */
  function approvals(
    setPendingApprovals: Dispatch<SetStateAction<ApprovalData[]>>,
  ): ApprovalData[] {
    const calls = (setPendingApprovals as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    return calls.reduce(
      (list: ApprovalData[], call) => (call[0] as (prev: ApprovalData[]) => ApprovalData[])(list),
      [] as ApprovalData[],
    );
  }

  it("keeps a subagent's card when this chat's run ends", () => {
    const { eventSource, setPendingApprovals } = wire();

    eventSource.emit(
      "tool_approval_request",
      approval({ toolCallId: "child-call", sessionId: "child-chat" }),
    );
    eventSource.emit("done", {});

    expect(approvals(setPendingApprovals).map((card) => card.toolCallId)).toEqual(["child-call"]);
  });

  it("drops this chat's own cards when its run ends", () => {
    const { eventSource, setPendingApprovals } = wire();

    eventSource.emit(
      "tool_approval_request",
      approval({ toolCallId: "own-call", sessionId: "session-a" }),
    );
    eventSource.emit("done", {});

    expect(approvals(setPendingApprovals)).toEqual([]);
  });

  it("marks the chat busy for its own approval only", () => {
    const { eventSource, setIsLoading } = wire();

    eventSource.emit(
      "tool_approval_request",
      approval({ toolCallId: "child-call", sessionId: "child-chat" }),
    );
    expect(setIsLoading).not.toHaveBeenCalled();

    eventSource.emit(
      "tool_approval_request",
      approval({ toolCallId: "own-call", sessionId: "session-a" }),
    );
    expect(setIsLoading).toHaveBeenCalledWith(true);
  });
});
