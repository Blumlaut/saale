import { describe, it, expect } from "vitest";
import {
  clearNestedCalls,
  createNestedCallRecorder,
  recordNestedCall,
  takeNestedCalls,
  type NestedCall,
} from "@/lib/pi/nested-attachments";

/**
 * A script's calls are the script's: Pi reports them under `<script call>/<n>`
 * and the transcript never sees them. What the user was shown still has to
 * arrive, so the calls that share a file or a picture are kept until the tracker
 * claims them.
 */

const SESSION = "session-nested";

function call(id: string, name = "show_file"): NestedCall {
  return {
    id,
    name,
    args: { filePath: "out/report.zip" },
    result: "Shared file",
    isError: false,
  };
}

describe("nested calls", () => {
  it("hands back the calls nested in the parent that ended", () => {
    recordNestedCall(SESSION, call("script-1/1"));
    recordNestedCall(SESSION, call("script-1/2"));

    expect(takeNestedCalls(SESSION, "script-1").map((entry) => entry.id)).toEqual([
      "script-1/1",
      "script-1/2",
    ]);
    // Claimed once: the next script's end must not repeat them in the transcript.
    expect(takeNestedCalls(SESSION, "script-1")).toEqual([]);
  });

  it("leaves another call's scripts alone", () => {
    recordNestedCall(SESSION, call("script-1/1"));
    recordNestedCall(SESSION, call("script-2/1"));

    expect(takeNestedCalls(SESSION, "script-2").map((entry) => entry.id)).toEqual(["script-2/1"]);
    expect(takeNestedCalls(SESSION, "script-1").map((entry) => entry.id)).toEqual(["script-1/1"]);
  });

  it("claims a script inside a script along with its parent", () => {
    recordNestedCall(SESSION, call("script-1/1/1"));

    expect(takeNestedCalls(SESSION, "script-1").map((entry) => entry.id)).toEqual(["script-1/1/1"]);
  });

  it("does not confuse a prefix with a longer call id", () => {
    recordNestedCall(SESSION, call("script-10/1"));

    expect(takeNestedCalls(SESSION, "script-1")).toEqual([]);
  });

  it("keeps chats apart", () => {
    recordNestedCall(SESSION, call("script-1/1"));

    expect(takeNestedCalls("another-session", "script-1")).toEqual([]);
    expect(takeNestedCalls(SESSION, "script-1")).toHaveLength(1);
  });

  it("forgets everything a chat held", () => {
    recordNestedCall(SESSION, call("script-1/1"));
    clearNestedCalls(SESSION);

    expect(takeNestedCalls(SESSION, "script-1")).toEqual([]);
  });
});

describe("the recorder extension", () => {
  /** A fake Pi API that keeps the hooks a factory registers. */
  function fakePi() {
    const handlers: Record<string, (event: unknown) => unknown> = {};
    const pi = {
      on: (event: string, handler: (event: unknown) => unknown) => {
        handlers[event] = handler;
        return () => {};
      },
    };
    return { pi, handlers };
  }

  const nestedResult = {
    type: "tool_result",
    toolCallId: "script-1/1",
    parentToolCallId: "script-1",
    toolName: "show_file",
    input: { filePath: "out/report.zip", description: "the build" },
    content: [{ type: "text", text: 'Shared file "report.zip" (18.6 MB).' }],
    isError: false,
  };

  it("keeps a file a script shared, with its arguments and result", () => {
    const { pi, handlers } = fakePi();
    createNestedCallRecorder(SESSION)(pi as never);

    handlers.tool_result!(nestedResult);

    expect(takeNestedCalls(SESSION, "script-1")).toEqual([
      {
        id: "script-1/1",
        name: "show_file",
        args: { filePath: "out/report.zip", description: "the build" },
        result: 'Shared file "report.zip" (18.6 MB).',
        isError: false,
      },
    ]);
  });

  it("ignores a call the user is not meant to see", () => {
    const { pi, handlers } = fakePi();
    createNestedCallRecorder(SESSION)(pi as never);

    handlers.tool_result!({
      ...nestedResult,
      toolCallId: "script-2/1",
      parentToolCallId: "script-2",
      toolName: "bash",
      input: { command: "ls" },
    });

    expect(takeNestedCalls(SESSION, "script-2")).toEqual([]);
  });

  it("ignores the model's own call", () => {
    const { pi, handlers } = fakePi();
    createNestedCallRecorder(SESSION)(pi as never);

    const { parentToolCallId: _nested, ...topLevel } = nestedResult;
    handlers.tool_result!(topLevel);

    expect(takeNestedCalls(SESSION, "script-1")).toEqual([]);
  });

  it("starts a run with nothing left over from the last one", () => {
    const { pi, handlers } = fakePi();
    createNestedCallRecorder(SESSION)(pi as never);

    handlers.tool_result!(nestedResult);
    handlers.agent_start!({});

    expect(takeNestedCalls(SESSION, "script-1")).toEqual([]);
  });

  it("keeps a failed share, so the reason reaches the transcript", () => {
    const { pi, handlers } = fakePi();
    createNestedCallRecorder(SESSION)(pi as never);

    handlers.tool_result!({
      ...nestedResult,
      content: [{ type: "text", text: "File not found: out/report.zip" }],
      isError: true,
    });

    const [kept] = takeNestedCalls(SESSION, "script-1");
    expect(kept?.isError).toBe(true);
    expect(kept?.result).toBe("File not found: out/report.zip");
  });
});
