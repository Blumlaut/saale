/**
 * The SSE response a terminal reader is served from.
 *
 * Both terminals do the same thing with a reader: attach it, forward every
 * event as one SSE frame, ping while the command prints nothing, and close once
 * the run is over. Only the attachment differs.
 */

import { createSseHeartbeat } from "@/lib/pi/sse-heartbeat";
import { isClosedControllerError } from "@/lib/pi/sse-controller";
import { formatSseEvent } from "@/lib/pi/stream-logic";

const SSE_HEADERS = {
  "Content-Type": "text/event-stream",
  "Cache-Control": "no-cache",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};

/** Quiet enough for a long build, busy enough that a proxy keeps the pipe. */
const SSE_HEARTBEAT_INTERVAL_MS = 15_000;

/** One reader's hold on a terminal that may still be live. */
export interface SseAttachment {
  live: boolean;
  detach(): void;
}

export interface TerminalSseOptions<T extends { type: string }> {
  /** Names the reader in a log line: `chat <id>` or a shell's target. */
  label: string;
  /** Attach a listener, replaying what the terminal printed so far. */
  attach: (listener: (event: T) => void) => SseAttachment | null;
  /** Whether this event ends the stream. */
  endsOn: (event: T) => boolean;
}

/** A response that follows one terminal until it ends or the reader leaves. */
export function streamTerminalSse<T extends { type: string }>(
  options: TerminalSseOptions<T>,
): Response {
  const { label, attach, endsOn } = options;
  const encoder = new TextEncoder();
  let detach: (() => void) | null = null;

  const stream = new ReadableStream({
    start(controller) {
      const heartbeat = createSseHeartbeat(controller, SSE_HEARTBEAT_INTERVAL_MS);
      let closed = false;

      const finish = () => {
        if (closed) return;
        closed = true;
        heartbeat.stop();
        try {
          controller.close();
        } catch (err) {
          // Already closed by the runtime.
          if (!isClosedControllerError(err)) {
            console.warn(`Terminal stream for ${label} failed to close:`, err);
          }
        }
      };

      const send = (event: string, payload: T) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(formatSseEvent(event, payload)));
        } catch (err) {
          detach?.();
          finish();
          // The reader left; the command carries on without it.
          if (!isClosedControllerError(err)) {
            console.warn(`Terminal stream for ${label} failed to send ${event}:`, err);
          }
        }
      };

      const attachment = attach((event) => {
        send(event.type, event);
        if (endsOn(event)) finish();
      });

      // Nothing to read: an open connection would only keep a proxy waiting.
      if (!attachment) {
        finish();
        return;
      }

      detach = attachment.detach;
      if (!attachment.live) finish();
    },
    cancel() {
      detach?.();
      detach = null;
    },
  });

  return new Response(stream, { headers: SSE_HEADERS });
}
