import { describe, expect, it, vi } from "vitest";
import { streamTerminalSse, type SseAttachment } from "@/lib/terminal/sse-stream";

/**
 * The SSE response both terminal readers are served from.
 *
 * A reader with nothing behind it must not hold a proxy open, an ending event
 * closes the connection after it is sent, and a cancelled stream lets go of the
 * run it was watching.
 */

type TestEvent = { type: "data"; text: string } | { type: "exit"; exitCode: number };

function attachment(live: boolean, detach = vi.fn()): SseAttachment {
  return { live, detach };
}

describe("streamTerminalSse", () => {
  it("answers with SSE headers and closes at once when nothing is attached", async () => {
    const response = streamTerminalSse<TestEvent>({
      label: "chat 1",
      attach: () => null,
      endsOn: (event) => event.type === "exit",
    });

    expect(response.headers.get("Content-Type")).toBe("text/event-stream");
    expect(response.headers.get("Cache-Control")).toBe("no-cache");
    expect(response.headers.get("X-Accel-Buffering")).toBe("no");
    await expect(response.text()).resolves.toBe("");
  });

  it("writes every event as one frame and closes on the ending one", async () => {
    const response = streamTerminalSse<TestEvent>({
      label: "chat 1",
      attach: (listen) => {
        listen({ type: "data", text: "hello" });
        listen({ type: "exit", exitCode: 0 });
        return attachment(false);
      },
      endsOn: (event) => event.type === "exit",
    });

    await expect(response.text()).resolves.toBe(
      'event: data\ndata: {"type":"data","text":"hello"}\n\n' +
        'event: exit\ndata: {"type":"exit","exitCode":0}\n\n',
    );
  });

  it("lets go of a live run when the reader cancels", async () => {
    vi.useFakeTimers();
    try {
      const detach = vi.fn();
      const response = streamTerminalSse<TestEvent>({
        label: "chat 1",
        attach: () => attachment(true, detach),
        endsOn: (event) => event.type === "exit",
      });

      const reader = response.body?.getReader();
      await reader?.cancel();
      expect(detach).toHaveBeenCalledTimes(1);
      // The heartbeat finds the controller closed and stops itself.
      await vi.advanceTimersByTimeAsync(15_000);
    } finally {
      vi.useRealTimers();
    }
  });
});
