import { describe, it, expect, vi, beforeEach } from "vitest";
import { ACTIVE_SESSION_HEARTBEAT_MS, ACTIVE_SESSION_TTL_SECONDS } from "@/lib/redis";

// ─── Mocks ─────────────────────────────────────────────────────────────────

const mockSaveAssistantMessage = vi.fn();
vi.mock("@/lib/pi/stream-helpers", () => ({
  saveAssistantMessage: (...args: unknown[]) => mockSaveAssistantMessage(...args),
}));

const mockPublishSessionEvent = vi.fn();
const mockResetSessionEvents = vi.fn();
vi.mock("@/lib/pi/session-events", () => ({
  publishSessionEvent: (...args: unknown[]) => mockPublishSessionEvent(...args),
  resetSessionEvents: (...args: unknown[]) => mockResetSessionEvents(...args),
}));

const mockRegisterActiveSession = vi.fn();
const mockUnregisterActiveSession = vi.fn();
vi.mock("@/lib/redis", async () => {
  // The heartbeat cadence is the real module's contract (see redis.ts); only
  // the Redis calls are stubbed.
  const actual = await vi.importActual<typeof import("@/lib/redis")>("@/lib/redis");
  return {
    ACTIVE_SESSION_HEARTBEAT_MS: actual.ACTIVE_SESSION_HEARTBEAT_MS,
    ACTIVE_SESSION_TTL_SECONDS: actual.ACTIVE_SESSION_TTL_SECONDS,
    registerActiveSession: (...args: unknown[]) => mockRegisterActiveSession(...args),
    unregisterActiveSession: (...args: unknown[]) => mockUnregisterActiveSession(...args),
  };
});

const mockChatSessionUpdate = vi.fn();
const mockChatMessageDeleteMany = vi.fn();
const mockChatRunDeleteMany = vi.fn();
const mockChatRunUpdateMany = vi.fn();
vi.mock("@/lib/db", () => ({
  prisma: {
    chatSession: {
      update: (...args: unknown[]) => mockChatSessionUpdate(...args),
    },
    chatMessage: {
      deleteMany: (...args: unknown[]) => mockChatMessageDeleteMany(...args),
    },
    chatRun: {
      deleteMany: (...args: unknown[]) => mockChatRunDeleteMany(...args),
      updateMany: (...args: unknown[]) => mockChatRunUpdateMany(...args),
    },
  },
}));

const mockSaveCompactionMessage = vi.fn();
vi.mock("@/lib/chat/compaction", () => ({
  saveCompactionMessage: (...args: unknown[]) => mockSaveCompactionMessage(...args),
}));

const mockRecordUsage = vi.fn();
vi.mock("@/lib/usage/record", async (importOriginal) => ({
  // The row shaping stays real; only the write is stubbed.
  ...(await importOriginal<typeof import("@/lib/usage/record")>()),
  recordUsage: (...args: unknown[]) => mockRecordUsage(...args),
}));

import { createSessionEventTracker } from "@/lib/pi/session-event-tracker";
import { requestSessionAbort, wasSessionAbortRequested } from "@/lib/pi/abort-request";
import { recordNestedCall } from "@/lib/pi/nested-attachments";
import type { AgentSession } from "@earendil-works/pi-coding-agent";

// ─── Helpers ────────────────────────────────────────────────────────────────

interface FakeAgentEvent {
  type: string;
  [key: string]: unknown;
}

function createFakeSession(
  options: {
    contextTokens?: number | null;
    contextWindow?: number;
    systemPrompt?: string;
    messages?: unknown[];
    tools?: Record<string, unknown>[];
  } = {},
) {
  const listeners = new Set<(event: FakeAgentEvent) => void>();
  const contextWindow = options.contextWindow ?? 100_000;
  const tools = options.tools ?? [];
  return {
    subscribe: (listener: (event: FakeAgentEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit: (event: FakeAgentEvent) => {
      for (const listener of [...listeners]) listener(event);
    },
    model: { contextWindow },
    compact: vi.fn().mockResolvedValue({ tokensBefore: 50 }),
    // What the turn stats measure besides Pi's total.
    systemPrompt: options.systemPrompt ?? "",
    messages: options.messages ?? [],
    getActiveToolNames: () => tools.map((tool) => String(tool.name)),
    getToolDefinition: (name: string) => tools.find((tool) => tool.name === name),
    // Pi's own context accounting  the tracker must publish this, not a sum
    // of per-message usage.
    getContextUsage: () => ({
      tokens: options.contextTokens === undefined ? 42_000 : options.contextTokens,
      contextWindow,
      percent:
        options.contextTokens === null
          ? null
          : ((options.contextTokens ?? 42_000) / contextWindow) * 100,
    }),
  } as unknown as AgentSession & { emit: (event: FakeAgentEvent) => void };
}

/** Let pending promise chains (DB saves → publishes) settle. */
const flush = () => new Promise((resolve) => setImmediate(resolve));

interface PublishedEvent {
  event: string;
  data: Record<string, unknown>;
}

function setup() {
  const published: PublishedEvent[] = [];
  mockPublishSessionEvent.mockImplementation((_sessionId: string, event: string, data: unknown) => {
    published.push({ event, data: data as Record<string, unknown> });
    return Promise.resolve(published.length);
  });
  mockResetSessionEvents.mockResolvedValue(undefined);
  mockRegisterActiveSession.mockResolvedValue(undefined);
  mockUnregisterActiveSession.mockResolvedValue(undefined);
  mockChatSessionUpdate.mockResolvedValue({});
  mockChatMessageDeleteMany.mockResolvedValue({ count: 1 });
  mockSaveCompactionMessage.mockResolvedValue(undefined);
  mockRecordUsage.mockResolvedValue(undefined);
  return { published };
}

/**
 * Emit a full single-turn run up to (but not including) agent_settled.
 */
function emitRun(session: ReturnType<typeof createFakeSession>, text: string = "Hello"): void {
  session.emit({ type: "agent_start" });
  session.emit({
    type: "message_update",
    message: { role: "assistant", content: [{ type: "text", text }] },
  });
  session.emit({
    type: "turn_end",
    message: { role: "assistant", content: [{ type: "text", text }] },
    toolResults: [],
  });
  session.emit({
    type: "agent_end",
    messages: [{ role: "assistant", content: [{ type: "text", text }] }],
  });
}

describe("createSessionEventTracker", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("publishes the full turn lifecycle and saves to DB", async () => {
    const { published } = setup();
    let savedCounter = 0;
    mockSaveAssistantMessage.mockImplementation(() => {
      savedCounter++;
      return Promise.resolve({ id: `msg-${savedCounter}` });
    });

    const session = createFakeSession();
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    session.emit({ type: "agent_start" });
    session.emit({
      type: "message_update",
      message: { role: "assistant", content: [{ type: "text", text: "Hello world" }] },
    });
    session.emit({
      type: "turn_end",
      message: { role: "assistant", content: [{ type: "text", text: "Hello world" }] },
      toolResults: [],
    });
    session.emit({
      type: "agent_end",
      messages: [{ role: "assistant", content: [{ type: "text", text: "Hello world" }] }],
    });
    session.emit({ type: "agent_settled" });

    await flush();
    await flush();

    const events = published.map((p) => p.event);
    expect(events).toContain("turn_start");
    expect(events).toContain("token");
    expect(events).toContain("turn_end");
    expect(events).toContain("message_saved");
    expect(events).toContain("done");

    // The token event carries cumulative text + a turnId.
    const token = published.find((p) => p.event === "token")!;
    expect(token.data.text).toBe("Hello world");
    expect(typeof token.data.turnId).toBe("string");

    // message_saved pairs the same turnId with the DB message id.
    const turnId = token.data.turnId;
    const saved = published.find((p) => p.event === "message_saved")!;
    expect(saved.data.turnId).toBe(turnId);
    expect(saved.data.messageId).toBe("msg-1");

    // turn_end references the same turn.
    const turnEnd = published.find((p) => p.event === "turn_end")!;
    expect(turnEnd.data.turnId).toBe(turnId);

    // The assistant message was persisted with the streamed content.
    expect(mockSaveAssistantMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "s1",
        content: "Hello world",
        parentMessageId: null,
      }),
    );
  });

  it("clears the event buffer at the start of a run", async () => {
    setup();
    mockSaveAssistantMessage.mockResolvedValue({ id: "msg-1" });

    const session = createFakeSession();
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    session.emit({ type: "agent_start" });

    expect(mockResetSessionEvents).toHaveBeenCalledWith("s1");
  });

  it("forwards tool_execution_update as tool_update, throttled per tool call", async () => {
    vi.useFakeTimers();
    try {
      const { published } = setup();
      mockSaveAssistantMessage.mockResolvedValue({ id: "msg-1" });

      const session = createFakeSession();
      createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

      session.emit({
        type: "tool_execution_start",
        toolCallId: "tc-1",
        toolName: "bash",
        args: { command: "sleep 300" },
      });
      // Pi's bash tool streams output at ~100ms; the tracker must forward it
      // (normalized to text) but throttle to ~1/s so the buffer isn't flooded.
      session.emit({
        type: "tool_execution_update",
        toolCallId: "tc-1",
        toolName: "bash",
        args: { command: "sleep 300" },
        partialResult: { content: [{ type: "text", text: "chunk-1" }] },
      });
      session.emit({
        type: "tool_execution_update",
        toolCallId: "tc-1",
        toolName: "bash",
        args: { command: "sleep 300" },
        partialResult: { content: [{ type: "text", text: "chunk-2" }] },
      });

      let updates = published.filter((p) => p.event === "tool_update");
      expect(updates).toHaveLength(1);
      expect(updates[0]!.data.partialResult).toBe("chunk-1");
      expect(updates[0]!.data.toolCallId).toBe("tc-1");
      expect(typeof updates[0]!.data.turnId).toBe("string");

      // After the throttle window, the next update is forwarded again.
      vi.advanceTimersByTime(1001);
      session.emit({
        type: "tool_execution_update",
        toolCallId: "tc-1",
        toolName: "bash",
        args: { command: "sleep 300" },
        partialResult: { content: [{ type: "text", text: "chunk-3" }] },
      });

      updates = published.filter((p) => p.event === "tool_update");
      expect(updates).toHaveLength(2);
      expect(updates[1]!.data.partialResult).toBe("chunk-3");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the active-session flag fresh for as long as the run lasts", async () => {
    vi.useFakeTimers();
    try {
      setup();
      mockSaveAssistantMessage.mockResolvedValue({ id: "msg-1" });

      const session = createFakeSession();
      createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

      // A long silent tool call emits no events, so the heartbeat. not the
      // events. has to keep the flag fresh, several times inside the liveness
      // TTL, or a live run would look dead.
      const beats = Math.floor(
        (ACTIVE_SESSION_TTL_SECONDS * 1000 - 1) / ACTIVE_SESSION_HEARTBEAT_MS,
      );
      expect(beats).toBeGreaterThanOrEqual(2);
      await vi.advanceTimersByTimeAsync(ACTIVE_SESSION_HEARTBEAT_MS * (beats + 1));
      expect(mockRegisterActiveSession).toHaveBeenCalledWith("u1", "s1");
      expect(mockRegisterActiveSession).toHaveBeenCalledTimes(beats + 1);

      // Pi not streaming does not end the run. a prompt deferred to a
      // compaction holds the chat while isStreaming is false.
      await vi.advanceTimersByTimeAsync(ACTIVE_SESSION_HEARTBEAT_MS * 2);
      expect(mockRegisterActiveSession).toHaveBeenCalledTimes(beats + 3);

      // The settle does.
      session.emit({ type: "agent_start" });
      session.emit({ type: "agent_settled" });
      const after = mockRegisterActiveSession.mock.calls.length;
      await vi.advanceTimersByTimeAsync(ACTIVE_SESSION_HEARTBEAT_MS * 6);
      expect(mockRegisterActiveSession.mock.calls.length).toBe(after);
    } finally {
      vi.useRealTimers();
    }
  });

  it("announces a call the model is still writing arguments for", async () => {
    const { published } = setup();
    mockSaveAssistantMessage.mockResolvedValue({ id: "msg-1" });

    const session = createFakeSession();
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    vi.useFakeTimers();
    try {
      // `toolcall_start`: the id and name are known, the arguments are not.
      session.emit({
        type: "message_update",
        message: {
          role: "assistant",
          content: [{ type: "toolCall", id: "tc-1", name: "bash", arguments: {} }],
        },
      });
      // Then each argument delta re-sends the message with the arguments so far.
      // Published at most once per TOOL_PENDING_THROTTLE_MS: `tool_start` carries
      // the final arguments, so the live view can be coarser than the deltas.
      vi.advanceTimersByTime(250);
      session.emit({
        type: "message_update",
        message: {
          role: "assistant",
          content: [{ type: "toolCall", id: "tc-1", name: "bash", arguments: { command: "git" } }],
        },
      });
      vi.advanceTimersByTime(250);
      // A delta that changes nothing (text, not arguments) says nothing new.
      session.emit({
        type: "message_update",
        message: {
          role: "assistant",
          content: [
            { type: "text", text: "running it" },
            { type: "toolCall", id: "tc-1", name: "bash", arguments: { command: "git" } },
          ],
        },
      });
      session.emit({
        type: "message_update",
        message: {
          role: "assistant",
          content: [
            { type: "toolCall", id: "tc-1", name: "bash", arguments: { command: "git s" } },
          ],
        },
      });
    } finally {
      vi.useRealTimers();
    }

    const pending = published.filter((p) => p.event === "tool_pending");
    expect(pending).toHaveLength(3);
    expect(pending[0]!.data).toMatchObject({ toolCallId: "tc-1", toolName: "bash", args: {} });
    expect(pending[1]!.data).toMatchObject({ args: { command: "git" } });
    expect(pending[2]!.data).toMatchObject({ args: { command: "git s" } });
    expect(typeof pending[2]!.data.turnId).toBe("string");

    // Execution hands the arguments over to `tool_start`; nothing is announced
    // for that call afterwards, even if a replayed update refers to it again.
    session.emit({
      type: "tool_execution_start",
      toolCallId: "tc-1",
      toolName: "bash",
      args: { command: "git status" },
    });
    session.emit({
      type: "message_update",
      message: {
        role: "assistant",
        content: [{ type: "toolCall", id: "tc-1", name: "bash", arguments: { command: "git " } }],
      },
    });
    expect(published.filter((p) => p.event === "tool_pending")).toHaveLength(3);

    const toolStart = published.find((p) => p.event === "tool_start")!;
    expect(toolStart.data.turnId).toBe(pending[0]!.data.turnId);
  });

  it("sends a bounded prefix for a pending call's long arguments", async () => {
    const { published } = setup();
    mockSaveAssistantMessage.mockResolvedValue({ id: "msg-1" });

    const session = createFakeSession();
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    const body = "line of a long file\n".repeat(2_000);
    const emitArgs = (content: string) =>
      session.emit({
        type: "message_update",
        message: {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "tc-1",
              name: "write",
              arguments: { path: "big.txt", content },
            },
          ],
        },
      });

    vi.useFakeTimers();
    try {
      emitArgs(body.slice(0, 50));
      vi.advanceTimersByTime(250);
      emitArgs(body);
      vi.advanceTimersByTime(250);
      // The preview already holds its full prefix, so more body is not re-sent.
      emitArgs(`${body}tail`);
    } finally {
      vi.useRealTimers();
    }

    const pending = published.filter((p) => p.event === "tool_pending");
    expect(pending).toHaveLength(2);
    for (const event of pending) {
      expect(JSON.stringify(event.data.args).length).toBeLessThan(5_000);
    }
    const preview = pending[1]!.data.args as { path: string; content: string };
    expect(preview.path).toBe("big.txt");
    expect(preview.content.endsWith("…")).toBe(true);

    const full = { path: "big.txt", content: body };
    session.emit({
      type: "tool_execution_start",
      toolCallId: "tc-1",
      toolName: "write",
      args: full,
    });
    expect(published.find((p) => p.event === "tool_start")!.data.args).toEqual(full);
  });

  it("sends only the tail of a chatty tool's live output", async () => {
    const { published } = setup();
    const session = createFakeSession();
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    session.emit({ type: "tool_execution_start", toolCallId: "tc-1", toolName: "bash", args: {} });
    // Live output is the whole output so far: a command that keeps printing
    // would re-send all of it on every update.
    const output = `${"x".repeat(20_000)}the end`;
    session.emit({
      type: "tool_execution_update",
      toolCallId: "tc-1",
      toolName: "bash",
      args: {},
      partialResult: { content: [{ type: "text", text: output }] },
    });

    const [update] = published.filter((p) => p.event === "tool_update");
    const live = update!.data.partialResult as string;
    expect(live.length).toBeLessThan(output.length);
    expect(live.startsWith("…")).toBe(true);
    expect(live.endsWith("the end")).toBe(true);

    // The result itself still arrives whole when the call ends.
    session.emit({
      type: "tool_execution_end",
      toolCallId: "tc-1",
      toolName: "bash",
      result: { content: [{ type: "text", text: output }] },
      isError: false,
    });
    expect(published.find((p) => p.event === "tool_end")!.data.result).toBe(output);
  });

  it("emits tool_start / tool_end with the turnId", async () => {
    const { published } = setup();
    mockSaveAssistantMessage.mockResolvedValue({ id: "msg-1" });

    const session = createFakeSession();
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    session.emit({
      type: "message_update",
      message: {
        role: "assistant",
        content: [{ type: "toolCall", id: "tc-1", name: "search", arguments: { q: "x" } }],
      },
    });
    session.emit({
      type: "tool_execution_start",
      toolCallId: "tc-1",
      toolName: "search",
      args: { q: "x" },
    });
    session.emit({
      type: "tool_execution_end",
      toolCallId: "tc-1",
      toolName: "search",
      result: "found",
      isError: false,
    });

    const toolStart = published.find((p) => p.event === "tool_start")!;
    expect(toolStart.data).toMatchObject({
      toolCallId: "tc-1",
      toolName: "search",
      args: { q: "x" },
    });
    expect(typeof toolStart.data.turnId).toBe("string");

    const toolEnd = published.find((p) => p.event === "tool_end")!;
    expect(toolEnd.data.turnId).toBe(toolStart.data.turnId);
    expect(toolEnd.data.result).toBe("found");
    expect(toolEnd.data.isError).toBe(false);
  });

  it("surfaces a file a script shared, on the stream and in the row", async () => {
    const { published } = setup();
    mockSaveAssistantMessage.mockResolvedValue({ id: "msg-1" });

    const session = createFakeSession();
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    const assistant = {
      role: "assistant",
      content: [{ type: "toolCall", id: "tc-1", name: "codemode", arguments: { code: "await 1" } }],
    };
    session.emit({ type: "agent_start" });
    session.emit({ type: "message_update", message: assistant });
    session.emit({
      type: "tool_execution_start",
      toolCallId: "tc-1",
      toolName: "codemode",
      args: { code: "await 1" },
    });
    // The script shared a file while it ran: Pi tells the extension hooks, and
    // nothing else, so the call has to become the transcript's own.
    recordNestedCall("s1", {
      id: "tc-1/1",
      name: "show_file",
      args: { filePath: "out/build.zip" },
      result: "Shared file",
      isError: false,
    });
    session.emit({
      type: "tool_execution_end",
      toolCallId: "tc-1",
      toolName: "codemode",
      result: "Script completed",
      isError: false,
    });

    await flush();

    const shared = published.filter((event) => event.data.toolCallId === "tc-1/1");
    expect(shared.map((event) => event.event)).toEqual(["tool_start", "tool_end"]);
    expect(shared[0]!.data).toMatchObject({
      toolName: "show_file",
      args: { filePath: "out/build.zip" },
      turnId: published.find((event) => event.event === "tool_start")!.data.turnId,
    });
    expect(shared[1]!.data).toMatchObject({ result: "Shared file", isError: false });

    session.emit({ type: "turn_end", message: assistant, toolResults: [] });
    await flush();

    const saved = mockSaveAssistantMessage.mock.calls.at(-1)![0] as {
      toolCalls: { id: string; name: string }[];
    };
    expect(saved.toolCalls.map((call) => call.id)).toEqual(["tc-1", "tc-1/1"]);

    // agent_end writes the same row again, from the assistant message alone: the
    // shared file has to survive that write too.
    session.emit({ type: "agent_end", messages: [assistant] });
    await flush();
    await flush();

    const final = mockSaveAssistantMessage.mock.calls.at(-1)![0] as {
      toolCalls: { id: string; name: string }[];
    };
    expect(final.toolCalls.map((call) => call.id)).toEqual(["tc-1", "tc-1/1"]);
  });

  it("streams text as deltas after the turn's first snapshot", async () => {
    // Re-sending the whole text per token costs the block's length again on
    // every token: a long reasoning trace spends its bandwidth on the same
    // characters. The stream carries the chunk, and a full snapshot every
    // second keeps a client that joined mid-run or missed one repairable.
    const { published } = setup();
    mockSaveAssistantMessage.mockResolvedValue({ id: "msg-1" });

    const session = createFakeSession();
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    for (const text of ["He", "Hello", "Hello world"]) {
      session.emit({
        type: "message_update",
        message: { role: "assistant", content: [{ type: "text", text }] },
      });
    }

    const steps = published.filter((p) => p.event === "token" || p.event === "token_delta");
    expect(steps.map((p) => p.event)).toEqual(["token", "token_delta", "token_delta"]);
    expect(steps[0]!.data).toMatchObject({ text: "He" });
    expect(steps[1]!.data).toMatchObject({ delta: "llo", offset: 2 });
    expect(steps[2]!.data).toMatchObject({ delta: " world", offset: 5 });
  });

  it("streams reasoning as deltas, offset by the block's own length", async () => {
    const { published } = setup();
    const session = createFakeSession();
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    for (const thinking of ["hm", "hmm", "hmm, let me"]) {
      session.emit({
        type: "message_update",
        message: { role: "assistant", content: [{ type: "thinking", thinking }] },
      });
    }

    const steps = published.filter((p) => p.event === "thinking" || p.event === "thinking_delta");
    expect(steps.map((p) => p.event)).toEqual(["thinking", "thinking_delta", "thinking_delta"]);
    expect(steps[0]!.data).toMatchObject({ thinking: "hm" });
    expect(steps[1]!.data).toMatchObject({ delta: "m", offset: 2 });
    expect(steps[2]!.data).toMatchObject({ delta: ", let me", offset: 3 });
  });

  it("re-sends the whole field once a second", async () => {
    const { published } = setup();
    const session = createFakeSession();
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    vi.useFakeTimers();
    try {
      for (const text of ["a", "ab", "abc"]) {
        session.emit({
          type: "message_update",
          message: { role: "assistant", content: [{ type: "text", text }] },
        });
        vi.advanceTimersByTime(600);
      }
    } finally {
      vi.useRealTimers();
    }

    const steps = published.filter((p) => p.event === "token" || p.event === "token_delta");
    // Two seconds of stream: a snapshot at the start, a chunk, a snapshot, ...
    expect(steps.map((p) => p.event)).toEqual(["token", "token_delta", "token"]);
    expect(steps[2]!.data).toMatchObject({ text: "abc" });
  });

  it("sends the whole field when it no longer extends what was sent", async () => {
    // A retried turn rewrites its message: there is no chunk to append, so the
    // client is corrected immediately instead of waiting for the next tick.
    const { published } = setup();
    const session = createFakeSession();
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    session.emit({
      type: "message_update",
      message: { role: "assistant", content: [{ type: "text", text: "first try" }] },
    });
    session.emit({
      type: "message_update",
      message: { role: "assistant", content: [{ type: "text", text: "a better try" }] },
    });

    const steps = published.filter((p) => p.event === "token" || p.event === "token_delta");
    expect(steps.map((p) => p.event)).toEqual(["token", "token"]);
    expect(steps[1]!.data).toMatchObject({ text: "a better try" });
  });

  it("starts the next turn with a snapshot, not a chunk", async () => {
    const { published } = setup();
    mockSaveAssistantMessage.mockResolvedValue({ id: "msg-1" });
    const session = createFakeSession();
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    for (const text of ["First", "Second"]) {
      session.emit({
        type: "message_update",
        message: { role: "assistant", content: [{ type: "text", text }] },
      });
      session.emit({
        type: "turn_end",
        message: { role: "assistant", content: [{ type: "text", text }] },
        toolResults: [],
      });
    }

    const steps = published.filter((p) => p.event === "token_delta");
    expect(steps).toHaveLength(0);
  });

  it("assigns distinct turnIds across turns (no collisions)", async () => {
    const { published } = setup();
    mockSaveAssistantMessage.mockResolvedValue({ id: "msg-1" });

    const session = createFakeSession();
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    session.emit({
      type: "message_update",
      message: { role: "assistant", content: [{ type: "text", text: "First" }] },
    });
    session.emit({
      type: "turn_end",
      message: { role: "assistant", content: [{ type: "text", text: "First" }] },
      toolResults: [],
    });
    session.emit({
      type: "message_update",
      message: { role: "assistant", content: [{ type: "text", text: "Second" }] },
    });
    session.emit({
      type: "turn_end",
      message: { role: "assistant", content: [{ type: "text", text: "Second" }] },
      toolResults: [],
    });

    const turnStarts = published.filter((p) => p.event === "turn_start");
    expect(turnStarts).toHaveLength(2);
    expect(turnStarts[0]!.data.turnId).not.toBe(turnStarts[1]!.data.turnId);
  });

  it("keys a turn's live bubble and its saved row to the same start", async () => {
    // The live bubble and the row it becomes must agree on where the turn
    // sits in the conversation, otherwise a message delivered into the run
    // mid-turn sorts above the live bubble and then above the saved row (or
    // vice versa)  the "send now jumps up one message" bug.
    const { published } = setup();
    mockSaveAssistantMessage.mockResolvedValue({ id: "msg-1" });

    const session = createFakeSession();
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    vi.useFakeTimers();
    try {
      session.emit({ type: "agent_start" });
      const before = Date.now();
      session.emit({ type: "turn_start" });
      const after = Date.now();
      session.emit({
        type: "message_update",
        message: { role: "assistant", content: [{ type: "text", text: "Working" }] },
      });
      // The row is only written when the turn ends  long after it began.
      vi.setSystemTime(new Date(after + 1_000));
      session.emit({
        type: "turn_end",
        message: { role: "assistant", content: [{ type: "text", text: "Working" }] },
        toolResults: [],
      });

      const announced = published.find((p) => p.event === "turn_start")!;
      const startedAt = announced.data.startedAt as string;
      expect(Date.parse(startedAt)).toBeGreaterThanOrEqual(before);
      expect(Date.parse(startedAt)).toBeLessThanOrEqual(after);

      const saved = mockSaveAssistantMessage.mock.calls[0]![0] as { createdAt: Date };
      expect(saved.createdAt.toISOString()).toBe(startedAt);
      expect(saved.createdAt.getTime()).toBeLessThan(Date.now());
    } finally {
      vi.useRealTimers();
    }
  });

  it("orders the turns of a run by when each one began", async () => {
    const { published } = setup();
    let saved = 0;
    mockSaveAssistantMessage.mockImplementation(() => Promise.resolve({ id: `msg-${++saved}` }));

    const session = createFakeSession();
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    vi.useFakeTimers();
    try {
      for (const text of ["First", "Second"]) {
        session.emit({ type: "turn_start" });
        session.emit({
          type: "message_update",
          message: { role: "assistant", content: [{ type: "text", text }] },
        });
        vi.setSystemTime(Date.now() + 1_000);
        session.emit({
          type: "turn_end",
          message: { role: "assistant", content: [{ type: "text", text }] },
          toolResults: [],
        });
      }

      const [first, second] = mockSaveAssistantMessage.mock.calls.map(
        (call) => (call[0] as { createdAt: Date }).createdAt,
      );
      expect(first!.getTime()).toBeLessThan(second!.getTime());

      const declared = published.filter((p) => p.event === "turn_start");
      expect(Date.parse(declared[0]!.data.startedAt as string)).toBe(first!.getTime());
      expect(Date.parse(declared[1]!.data.startedAt as string)).toBe(second!.getTime());
    } finally {
      vi.useRealTimers();
    }
  });

  it("finalizes the last message at agent_end (updates existing turn message)", async () => {
    setup();
    mockSaveAssistantMessage.mockResolvedValue({ id: "msg-1" });

    const session = createFakeSession();
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    session.emit({
      type: "message_update",
      message: { role: "assistant", content: [{ type: "text", text: "Final" }] },
    });
    session.emit({
      type: "turn_end",
      message: { role: "assistant", content: [{ type: "text", text: "Final" }] },
      toolResults: [],
    });
    session.emit({
      type: "agent_end",
      messages: [{ role: "assistant", content: [{ type: "text", text: "Final" }] }],
    });

    await flush();
    await flush();

    // The agent_end finalize re-saves with the existing message id.
    const finalCall = mockSaveAssistantMessage.mock.calls.at(-1)![0] as { messageId?: string };
    expect(finalCall.messageId).toBe("msg-1");
  });

  it("defers done, unregister, and message count to agent_settled (not agent_end)", async () => {
    const { published } = setup();
    mockSaveAssistantMessage.mockResolvedValue({ id: "msg-1" });

    const session = createFakeSession();
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    emitRun(session, "Hi");

    await flush();
    await flush();

    // agent_end is NOT terminal: the SDK may still compact/retry/continue.
    expect(published.map((p) => p.event)).not.toContain("done");
    expect(mockUnregisterActiveSession).not.toHaveBeenCalled();

    session.emit({ type: "agent_settled" });

    await flush();
    await flush();

    expect(published.map((p) => p.event)).toContain("done");
    expect(mockUnregisterActiveSession).toHaveBeenCalledWith("u1", "s1");
    // The run record goes with the flag: the boot pass must not resume a run
    // that settled.
    expect(mockChatRunDeleteMany).toHaveBeenCalledWith({
      where: { sessionId: "s1", userId: "u1" },
    });
    expect(mockChatSessionUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "s1" },
        data: { messageCount: { increment: 1 }, lastActivityAt: expect.any(Date) },
      }),
    );
  });

  it("advances lastActivityAt on assistant output but NOT on tool state changes", async () => {
    setup();
    mockSaveAssistantMessage.mockResolvedValue({ id: "msg-1" });

    const session = createFakeSession();
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    // A tool call persists active-tool state  it must NOT advance
    // lastActivityAt (that would move the chat to the top of the list
    // without any real message activity).
    session.emit({
      type: "tool_execution_start",
      toolCallId: "tc-1",
      toolName: "bash",
      args: { command: "ls" },
    });
    session.emit({
      type: "tool_execution_end",
      toolCallId: "tc-1",
      toolName: "bash",
      result: "ok",
      isError: false,
    });

    const toolUpdates = mockChatSessionUpdate.mock.calls.filter(
      (call) => (call[0] as { data: Record<string, unknown> }).data.activeToolName !== undefined,
    );
    expect(toolUpdates.length).toBeGreaterThan(0);
    for (const call of toolUpdates) {
      const data = (call[0] as { data: Record<string, unknown> }).data;
      expect(data).not.toHaveProperty("lastActivityAt");
    }

    // Assistant output (settled run) is real activity  it must advance it.
    emitRun(session, "Hi");
    session.emit({ type: "agent_settled" });

    await flush();
    await flush();

    const agentEndUpdate = mockChatSessionUpdate.mock.calls.find(
      (call) => (call[0] as { data: Record<string, unknown> }).data.messageCount !== undefined,
    );
    expect(agentEndUpdate).toBeDefined();
    expect(
      (agentEndUpdate![0] as { data: Record<string, unknown> }).data.lastActivityAt,
    ).toBeInstanceOf(Date);
  });

  it("refreshes the run record's heartbeat for as long as the run lasts", async () => {
    vi.useFakeTimers();
    try {
      const { published } = setup();
      mockSaveAssistantMessage.mockResolvedValue({ id: "msg-1" });

      const session = createFakeSession();
      createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

      // A run whose agent is not streaming (a prompt deferred to a compaction)
      // is still the chat's run: a heartbeat that stopped would hand it to the
      // recovery pass, which would run the turn a second time.
      await vi.advanceTimersByTimeAsync(ACTIVE_SESSION_HEARTBEAT_MS * 2);

      expect(mockRegisterActiveSession).toHaveBeenCalledWith("u1", "s1");
      expect(mockChatRunUpdateMany).toHaveBeenCalledWith({
        where: { sessionId: "s1" },
        data: { heartbeatAt: expect.any(Date) },
      });

      session.emit({ type: "agent_start" });
      session.emit({ type: "turn_start" });
      session.emit({ type: "agent_settled" });
      await vi.advanceTimersByTimeAsync(ACTIVE_SESSION_HEARTBEAT_MS * 2);

      // Settled: nothing may keep saying the chat is running.
      const after = mockChatRunUpdateMany.mock.calls.length;
      await vi.advanceTimersByTimeAsync(ACTIVE_SESSION_HEARTBEAT_MS * 2);
      expect(mockChatRunUpdateMany.mock.calls.length).toBe(after);
      expect(published.map((event) => event.event)).toContain("done");
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops the run record only after the run's saves have landed", async () => {
    setup();
    const resolvers: Array<(value: { id: string }) => void> = [];
    mockSaveAssistantMessage.mockImplementation(
      () => new Promise<{ id: string }>((resolve) => resolvers.push(resolve)),
    );

    const session = createFakeSession();
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    emitRun(session, "Hi");
    session.emit({ type: "agent_settled" });
    await flush();

    // The reply is still being written: the record has to outlive it, or a
    // restart here resumes a run whose answer is already saved.
    expect(mockChatRunDeleteMany).not.toHaveBeenCalled();

    // The agent_end save chains off the turn's, so each one appears only once
    // the previous resolves.
    for (let i = 0; i < 6; i++) {
      for (const resolve of resolvers.splice(0)) resolve({ id: "msg-1" });
      await flush();
    }

    expect(mockChatRunDeleteMany).toHaveBeenCalledWith({
      where: { sessionId: "s1", userId: "u1" },
    });
  });

  it("dispose() stops listening for events", async () => {
    const { published } = setup();
    mockSaveAssistantMessage.mockResolvedValue({ id: "msg-1" });

    const session = createFakeSession();
    const tracker = createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    tracker.dispose();
    session.emit({
      type: "message_update",
      message: { role: "assistant", content: [{ type: "text", text: "ignored" }] },
    });

    expect(published).toHaveLength(0);
  });

  it("never calls session.compact() mid-run, even when usage crosses 85%", async () => {
    const { published } = setup();
    mockSaveAssistantMessage.mockResolvedValue({ id: "msg-1" });

    const session = createFakeSession();
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    session.emit({ type: "agent_start" });
    // Multi-turn run: each assistant message_end reports usage that pushes
    // the cumulative total far past any threshold. The old bug called
    // session.compact() on EVERY such event (it aborted the run and,
    // without an in-flight guard, double-compacted).
    for (let i = 0; i < 3; i++) {
      session.emit({
        type: "message_update",
        message: { role: "assistant", content: [{ type: "text", text: `turn ${i}` }] },
      });
      session.emit({
        type: "message_end",
        message: {
          role: "assistant",
          usage: { input: 60_000, output: 6_000, cacheRead: 0, cacheWrite: 0 },
        },
      });
      session.emit({
        type: "turn_end",
        message: { role: "assistant", content: [{ type: "text", text: `turn ${i}` }] },
        toolResults: [],
      });
    }

    await flush();

    expect(session.compact).not.toHaveBeenCalled();
    // Usage is still tracked and published for the UI.
    const usageEvents = published.filter((p) => p.event === "token_usage");
    expect(usageEvents.length).toBe(3);
    expect(usageEvents[2]!.data.total).toBe(198_000);
  });

  it("publishes Pi's own context size instead of summing per-message usage", async () => {
    const { published } = setup();

    const session = createFakeSession({ contextTokens: 42_000, contextWindow: 100_000 });
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    // A cached Anthropic-style response: nearly all of the prompt is a cache
    // read, so `input` alone says nothing about how full the context is.
    session.emit({ type: "agent_start" });
    session.emit({
      type: "message_end",
      message: {
        role: "assistant",
        usage: { input: 350, output: 900, cacheRead: 41_000, cacheWrite: 0 },
      },
    });

    await flush();

    const usage = published.find((p) => p.event === "token_usage")!;
    // Context occupancy comes from Pi, not from the (cache-excluded) counters.
    expect(usage.data.contextTokens).toBe(42_000);
    expect(usage.data.contextWindow).toBe(100_000);
    // Billed totals include the cache read, so the tooltip isn't a lie either.
    expect(usage.data.input).toBe(350);
    expect(usage.data.cacheRead).toBe(41_000);
    expect(usage.data.total).toBe(42_250);
  });

  it("publishes a null context size when Pi has none yet", async () => {
    const { published } = setup();

    // Right after a compaction and before the next response, Pi reports no
    // trustworthy token count. The event must still go out (the UI shows
    // "unavailable") rather than publishing a stale or invented number.
    const session = createFakeSession({ contextTokens: null });
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    session.emit({ type: "agent_start" });
    session.emit({
      type: "message_end",
      message: {
        role: "assistant",
        usage: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0 },
      },
    });

    await flush();

    const usage = published.find((p) => p.event === "token_usage")!;
    expect(usage.data.contextTokens).toBeNull();
    expect(usage.data.contextWindow).toBe(100_000);
  });

  it("counts the declared tool schemas apart from the system prompt", async () => {
    setup();
    mockSaveAssistantMessage.mockResolvedValue({ id: "msg-1" });

    // A coder-shaped session: a big tool catalog beside a prompt and a short
    // user message. Leaving the schemas out of the breakdown credits their
    // tokens to the prompt, which then looks ten times its real size.
    const session = createFakeSession({
      systemPrompt: "s".repeat(4000),
      messages: [{ role: "user", content: [{ type: "text", text: "u".repeat(400) }] }],
      tools: [
        {
          name: "bash",
          description: "d".repeat(40_000),
          parameters: { type: "object", properties: { command: { type: "string" } } },
        },
      ],
      contextTokens: 11_100,
    });
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    emitRun(session);
    await flush();
    await flush();

    const saved = mockSaveAssistantMessage.mock.calls[0]![0] as {
      stats?: { context: { parts: Record<string, number> } };
    };
    const parts = saved.stats!.context.parts;

    expect(parts.tools).toBeGreaterThan(9_000);
    expect(parts.systemPrompt).toBeGreaterThan(950);
    expect(parts.systemPrompt).toBeLessThan(1_050);
  });

  it("persists SDK auto-compaction between agent_end and agent_settled, defers done", async () => {
    const { published } = setup();
    mockSaveAssistantMessage.mockResolvedValue({ id: "msg-1" });

    const session = createFakeSession();
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    emitRun(session, "Final answer");
    // The SDK runs auto-compaction after agent_end (before settling).
    session.emit({ type: "compaction_start", reason: "threshold" });
    session.emit({
      type: "compaction_end",
      reason: "threshold",
      result: { summary: "Summary of the conversation", tokensBefore: 150_000 },
      aborted: false,
      willRetry: false,
    });
    session.emit({ type: "agent_settled" });

    await flush();
    await flush();
    await flush();

    // Compaction summary is persisted and forwarded.
    expect(mockSaveCompactionMessage).toHaveBeenCalledWith({
      sessionId: "s1",
      summary: "Summary of the conversation",
      tokensBefore: 150_000,
    });
    expect(published.map((p) => p.event)).toContain("compaction_start");
    expect(published.map((p) => p.event)).toContain("compaction_end");

    // done is emitted exactly once, only after settling.
    const doneEvents = published.filter((p) => p.event === "done");
    expect(doneEvents).toHaveLength(1);
    expect(published.findIndex((p) => p.event === "done")).toBeGreaterThan(
      published.findIndex((p) => p.event === "compaction_end"),
    );

    // The tracker disposed itself: later events are ignored.
    session.emit({
      type: "message_update",
      message: { role: "assistant", content: [{ type: "text", text: "after settle" }] },
    });
    expect(published.some((p) => p.event === "token")).toBe(true);
    const tokensAfter = published.filter((p) => p.event === "token").map((p) => p.data.text);
    expect(tokensAfter).not.toContain("after settle");
  });

  it("does not save a manual compaction the owning request persists", async () => {
    const { published } = setup();
    mockSaveAssistantMessage.mockResolvedValue({ id: "msg-1" });

    const session = createFakeSession();
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    // A /compact route owns manual compaction: it saves the summary itself. The
    // tracker can be subscribed while one runs (a run it aborted settles after
    // the compaction began), and saving here too duplicates the summary.
    session.emit({ type: "compaction_start", reason: "manual" });
    session.emit({
      type: "compaction_end",
      reason: "manual",
      result: { summary: "Manual summary", tokensBefore: 90_000 },
      aborted: false,
      willRetry: false,
    });

    await flush();

    expect(mockSaveCompactionMessage).not.toHaveBeenCalled();
    // Connected clients still learn that the compaction finished.
    const compactionEnd = published.find((p) => p.event === "compaction_end");
    expect(compactionEnd?.data.summary).toBe("Manual summary");
  });

  it("handles a continuation run (overflow retry) and emits done only once", async () => {
    const { published } = setup();
    mockSaveAssistantMessage.mockResolvedValue({ id: "msg-1" });

    const session = createFakeSession();
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    // Run 1: the context-overflow turn (agent stops, SDK compacts+continues).
    session.emit({ type: "agent_start" });
    session.emit({
      type: "message_update",
      message: { role: "assistant", content: [{ type: "text", text: "overflow" }] },
    });
    session.emit({
      type: "message_end",
      message: {
        role: "assistant",
        usage: { input: 90_000, output: 5_000, cacheRead: 0, cacheWrite: 0 },
      },
    });
    session.emit({
      type: "turn_end",
      message: { role: "assistant", content: [{ type: "text", text: "overflow" }] },
      toolResults: [],
    });
    session.emit({
      type: "agent_end",
      messages: [{ role: "assistant", content: [{ type: "text", text: "overflow" }] }],
    });
    session.emit({ type: "compaction_start", reason: "overflow" });
    session.emit({
      type: "compaction_end",
      reason: "overflow",
      result: { summary: "Compacted", tokensBefore: 180_000 },
      aborted: false,
      willRetry: true,
    });
    // Run 2: the SDK continued the interrupted turn.
    session.emit({ type: "agent_start" });
    session.emit({
      type: "message_update",
      message: { role: "assistant", content: [{ type: "text", text: "Recovered answer" }] },
    });
    session.emit({
      type: "turn_end",
      message: { role: "assistant", content: [{ type: "text", text: "Recovered answer" }] },
      toolResults: [],
    });
    session.emit({
      type: "agent_end",
      messages: [{ role: "assistant", content: [{ type: "text", text: "Recovered answer" }] }],
    });
    session.emit({ type: "agent_settled" });

    await flush();
    await flush();
    await flush();

    const events = published.map((p) => p.event);
    expect(events.filter((e) => e === "done")).toHaveLength(1);
    // Both turns were tracked (2 turn_starts, done only after the final settle).
    expect(events.filter((e) => e === "turn_start")).toHaveLength(2);
    expect(events.indexOf("done")).toBeGreaterThan(events.lastIndexOf("turn_end"));

    // Message count covers all turns of both runs.
    expect(mockChatSessionUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "s1" },
        data: { messageCount: { increment: 2 }, lastActivityAt: expect.any(Date) },
      }),
    );
  });

  it("persists the provider error on a terminal failure", async () => {
    setup();
    mockSaveAssistantMessage.mockResolvedValue({ id: "msg-1" });

    const session = createFakeSession();
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    // A provider failure is an assistant message with stopReason "error" and
    // no content  Pi does not throw, so this is the only failure signal.
    const failed = {
      role: "assistant",
      content: [],
      stopReason: "error",
      errorMessage: '400: {"message":"Invalid max_tokens value"}',
    };
    session.emit({ type: "agent_start" });
    session.emit({ type: "message_end", message: failed });
    session.emit({ type: "turn_end", message: failed, toolResults: [] });
    session.emit({ type: "agent_end", messages: [failed], willRetry: false });

    await flush();
    await flush();

    // turn_end cannot know whether the attempt will be retried, so the error is
    // written by the terminal agent_end finalize only.
    const turnSave = mockSaveAssistantMessage.mock.calls[0]![0] as { errorMessage?: string };
    expect(turnSave.errorMessage).toBeUndefined();
    const finalSave = mockSaveAssistantMessage.mock.calls.at(-1)![0] as { errorMessage?: string };
    expect(finalSave.errorMessage).toBe('400: {"message":"Invalid max_tokens value"}');
  });

  it("keeps partial output from an attempt that is about to be retried", async () => {
    setup();
    mockSaveAssistantMessage.mockResolvedValue({ id: "msg-1" });

    const session = createFakeSession();
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    // The stream died after the model had already produced text the user saw.
    const failed = {
      role: "assistant",
      content: [{ type: "text", text: "Starting to answer" }],
      stopReason: "error",
      errorMessage: "terminated",
    };
    session.emit({ type: "agent_start" });
    session.emit({
      type: "message_update",
      message: { role: "assistant", content: [{ type: "text", text: "Starting to answer" }] },
    });
    session.emit({ type: "turn_end", message: failed, toolResults: [] });
    session.emit({ type: "agent_end", messages: [failed], willRetry: true });

    await flush();
    await flush();

    // Nothing is deleted, and no error is reported: the attempt is provisional,
    // so the run's outcome is still open (a retry, or a user pressing stop).
    expect(mockChatMessageDeleteMany).not.toHaveBeenCalled();
    const saves = mockSaveAssistantMessage.mock.calls.map((c) => c[0] as { errorMessage?: string });
    expect(saves).toHaveLength(1);
    expect(saves[0]!.errorMessage).toBeUndefined();
  });

  it("does not record a user's stop as a provider error", async () => {
    setup();
    mockSaveAssistantMessage.mockResolvedValue({ id: "msg-1" });

    const session = createFakeSession();
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    // A cancelled request is reported exactly like a stream failure
    // (stopReason "error", errorMessage "terminated"), and the SDK marks it
    // retryable  the retry is what the abort then cancels.
    const aborted = {
      role: "assistant",
      content: [{ type: "text", text: "half an answer" }],
      stopReason: "error",
      errorMessage: "terminated",
    };
    session.emit({ type: "agent_start" });
    session.emit({
      type: "message_update",
      message: { role: "assistant", content: [{ type: "text", text: "half an answer" }] },
    });
    session.emit({ type: "turn_end", message: aborted, toolResults: [] });
    session.emit({ type: "agent_end", messages: [aborted], willRetry: true });
    session.emit({
      type: "auto_retry_start",
      attempt: 1,
      maxAttempts: 3,
      delayMs: 2000,
      errorMessage: "terminated",
    });
    session.emit({ type: "auto_retry_end", success: false, attempt: 1, finalError: "cancelled" });
    session.emit({ type: "agent_settled" });

    await flush();
    await flush();
    await flush();

    // The partial answer survives, with no error attached to it.
    expect(mockChatMessageDeleteMany).not.toHaveBeenCalled();
    const saves = mockSaveAssistantMessage.mock.calls.map((c) => c[0] as { errorMessage?: string });
    expect(saves.every((save) => save.errorMessage === undefined)).toBe(true);
  });

  it("ignores an SDK message with a true abort stop reason", async () => {
    setup();
    mockSaveAssistantMessage.mockResolvedValue({ id: "msg-1" });

    const session = createFakeSession();
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    const aborted = {
      role: "assistant",
      content: [{ type: "text", text: "partial" }],
      stopReason: "aborted",
      errorMessage: "Request was aborted",
    };
    session.emit({ type: "agent_start" });
    session.emit({ type: "turn_end", message: aborted, toolResults: [] });
    session.emit({ type: "agent_end", messages: [aborted], willRetry: false });

    await flush();
    await flush();

    const finalSave = mockSaveAssistantMessage.mock.calls.at(-1)![0] as { errorMessage?: string };
    expect(finalSave.errorMessage).toBeNull();
  });

  it("discards the failed turn when the SDK retries, keeping earlier turns", async () => {
    const { published } = setup();
    let savedCounter = 0;
    mockSaveAssistantMessage.mockImplementation(() => {
      savedCounter++;
      return Promise.resolve({ id: `msg-${savedCounter}` });
    });

    const session = createFakeSession();
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    // Attempt 1, turn 1: a real answer with a tool call  the SDK keeps this.
    session.emit({ type: "agent_start" });
    session.emit({
      type: "message_update",
      message: { role: "assistant", content: [{ type: "text", text: "Working on it" }] },
    });
    session.emit({
      type: "turn_end",
      message: { role: "assistant", content: [{ type: "text", text: "Working on it" }] },
      toolResults: [],
    });
    // Attempt 1, turn 2: the provider fails transiently.
    const failed = {
      role: "assistant",
      content: [],
      stopReason: "error",
      errorMessage: "503: service unavailable",
    };
    session.emit({ type: "turn_end", message: failed, toolResults: [] });
    session.emit({ type: "agent_end", messages: [failed], willRetry: true });
    session.emit({
      type: "auto_retry_start",
      attempt: 1,
      maxAttempts: 3,
      delayMs: 2000,
      errorMessage: "503: service unavailable",
    });

    await flush();
    await flush();

    // Only the failed turn's row is removed (`_prepareRetry` drops just the
    // last message)  the earlier turn stays part of the transcript.
    expect(mockChatMessageDeleteMany).toHaveBeenCalledTimes(1);
    expect(mockChatMessageDeleteMany).toHaveBeenCalledWith({
      where: { id: "msg-2", sessionId: "s1" },
    });

    // agent_end must not have persisted the doomed turn.
    const savedIds = mockSaveAssistantMessage.mock.calls.map(
      (c) => (c[0] as { messageId?: string }).messageId,
    );
    expect(savedIds).toEqual([undefined, undefined]);

    // The client is told to drop the bubble; retry progress is published.
    const discarded = published.find((p) => p.event === "turn_discarded")!;
    expect(discarded.data.messageId).toBe("msg-2");
    expect(typeof discarded.data.turnId).toBe("string");

    const retryStart = published.find((p) => p.event === "retry_start")!;
    expect(retryStart.data).toMatchObject({ attempt: 1, maxAttempts: 3, delayMs: 2000 });
  });

  it("starts a fresh group after discarding the root message", async () => {
    const { published } = setup();
    let savedCounter = 0;
    mockSaveAssistantMessage.mockImplementation(() => {
      savedCounter++;
      return Promise.resolve({ id: `msg-${savedCounter}` });
    });

    const session = createFakeSession();
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    // Single-turn failure: the doomed row IS the generation's root, so the
    // retried turn must not be linked to the deleted message.
    const failed = { role: "assistant", content: [], stopReason: "error", errorMessage: "429" };
    session.emit({ type: "agent_start" });
    session.emit({ type: "turn_end", message: failed, toolResults: [] });
    session.emit({ type: "agent_end", messages: [failed], willRetry: true });
    session.emit({
      type: "auto_retry_start",
      attempt: 1,
      maxAttempts: 3,
      delayMs: 2000,
      errorMessage: "429",
    });

    await flush();
    await flush();

    // Retry succeeds.
    session.emit({ type: "agent_start" });
    session.emit({
      type: "message_update",
      message: { role: "assistant", content: [{ type: "text", text: "Recovered" }] },
    });
    session.emit({
      type: "turn_end",
      message: { role: "assistant", content: [{ type: "text", text: "Recovered" }] },
      toolResults: [],
    });

    await flush();

    const retriedSave = mockSaveAssistantMessage.mock.calls.at(-1)![0] as {
      parentMessageId?: string | null;
    };
    expect(retriedSave.parentMessageId).toBeNull();
    expect(published.find((p) => p.event === "turn_discarded")!.data.messageId).toBe("msg-1");
  });

  it("does not count discarded attempts in the session message count", async () => {
    setup();
    mockSaveAssistantMessage.mockResolvedValue({ id: "msg-1" });

    const session = createFakeSession();
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    const failed = {
      role: "assistant",
      content: [],
      stopReason: "error",
      errorMessage: "503: service unavailable",
    };

    // Three attempts fail and are discarded, the fourth is terminal.
    for (let attempt = 0; attempt < 3; attempt++) {
      session.emit({ type: "agent_start" });
      session.emit({ type: "turn_end", message: failed, toolResults: [] });
      session.emit({ type: "agent_end", messages: [failed], willRetry: true });
    }
    session.emit({ type: "agent_start" });
    session.emit({ type: "turn_end", message: failed, toolResults: [] });
    session.emit({ type: "agent_end", messages: [failed], willRetry: false });
    session.emit({ type: "agent_settled" });

    await flush();
    await flush();
    await flush();

    // Only the terminal attempt left a row, so the count must match it.
    expect(mockChatMessageDeleteMany).toHaveBeenCalledTimes(3);
    expect(mockChatSessionUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ messageCount: { increment: 1 } }),
      }),
    );
  });

  it("does not report a user's stop on the terminal attempt as a provider error", async () => {
    setup();
    mockSaveAssistantMessage.mockResolvedValue({ id: "msg-1" });

    const session = createFakeSession();
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    // The user presses Stop during a run that has no retries left, so Pi does
    // not mark the attempt retryable  it looks exactly like a hard failure.
    const stopped = {
      role: "assistant",
      content: [{ type: "text", text: "half an answer" }],
      stopReason: "error",
      errorMessage: "terminated",
    };
    session.emit({ type: "agent_start" });
    requestSessionAbort("u1", "s1");
    session.emit({
      type: "message_update",
      message: { role: "assistant", content: [{ type: "text", text: "half an answer" }] },
    });
    session.emit({ type: "turn_end", message: stopped, toolResults: [] });
    session.emit({ type: "agent_end", messages: [stopped], willRetry: false });
    session.emit({ type: "agent_settled" });

    await flush();
    await flush();
    await flush();

    // The partial answer survives and carries no error.
    expect(mockChatMessageDeleteMany).not.toHaveBeenCalled();
    const saves = mockSaveAssistantMessage.mock.calls.map((c) => c[0] as { errorMessage?: string });
    expect(
      saves.every((save) => save.errorMessage === undefined || save.errorMessage === null),
    ).toBe(true);
  });

  it("does not let a stale stop request swallow a later real failure", async () => {
    setup();
    mockSaveAssistantMessage.mockResolvedValue({ id: "msg-1" });

    const session = createFakeSession();
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    // A stop requested after the previous run had already finished.
    requestSessionAbort("u1", "s1");

    const failed = {
      role: "assistant",
      content: [],
      stopReason: "error",
      errorMessage: '400: {"message":"Invalid max_tokens value"}',
    };
    // The new run clears it, so this genuine failure is reported.
    session.emit({ type: "agent_start" });
    session.emit({ type: "turn_end", message: failed, toolResults: [] });
    session.emit({ type: "agent_end", messages: [failed], willRetry: false });

    await flush();
    await flush();

    const finalSave = mockSaveAssistantMessage.mock.calls.at(-1)![0] as { errorMessage?: string };
    expect(finalSave.errorMessage).toBe('400: {"message":"Invalid max_tokens value"}');
    // The mark is consumed by the run it was meant for.
    expect(wasSessionAbortRequested("u1", "s1")).toBe(false);
  });

  it("bills a turn once, to the chat that ran it", async () => {
    setup();
    mockSaveAssistantMessage.mockResolvedValue({ id: "msg-1" });

    const session = createFakeSession();
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session, usageKind: "coder" });

    const message = {
      role: "assistant",
      provider: "anthropic",
      model: "claude-x",
      content: [{ type: "text", text: "Hello" }],
      usage: { input: 1200, output: 300, cost: { total: 0.02, totalFromProvider: true } },
    };
    session.emit({ type: "agent_start" });
    session.emit({ type: "message_update", message });
    session.emit({ type: "turn_end", message, toolResults: [] });
    // agent_end updates the row turn_end wrote, so it bills nothing more.
    session.emit({ type: "agent_end", messages: [message] });
    session.emit({ type: "agent_settled" });

    await flush();
    await flush();

    expect(mockRecordUsage).toHaveBeenCalledTimes(1);
    expect(mockRecordUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "u1",
        kind: "coder",
        provider: "anthropic",
        model: "claude-x",
        inputTokens: 1200,
        outputTokens: 300,
        cost: 0.02,
        billed: true,
        refId: "s1",
      }),
    );
  });

  it("publishes the end of a retry sequence", async () => {
    const { published } = setup();
    mockSaveAssistantMessage.mockResolvedValue({ id: "msg-1" });

    const session = createFakeSession();
    createSessionEventTracker({ sessionId: "s1", userId: "u1", session });

    session.emit({ type: "agent_start" });
    session.emit({ type: "auto_retry_end", success: false, attempt: 3, finalError: "503" });
    session.emit({ type: "agent_start" });
    session.emit({ type: "auto_retry_end", success: true, attempt: 2 });

    await flush();

    const retryEnds = published.filter((p) => p.event === "retry_end");
    expect(retryEnds).toHaveLength(2);
    expect(retryEnds[0]!.data).toMatchObject({ success: false, attempt: 3, finalError: "503" });
    expect(retryEnds[1]!.data).toMatchObject({ success: true, attempt: 2 });
  });
});
