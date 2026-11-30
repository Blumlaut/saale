/**
 * Telling a chat what a background subagent found.
 *
 * A blocking subagent answers inside the tool call that started it. A
 * background one has already returned by the time its child is done, so the
 * report arrives as a message in the chat that asked: `respondInChat` runs that
 * chat's agent, which is the same path a watcher's fire takes.
 *
 * The chat may still be mid-turn when the child settles. That is not a failure,
 * it is "come back later": the chat is busy, so the report waits for it.
 */

import { ChatBusyError, respondInChat } from "./respond-in-chat";

/** How long a report waits for the chat it belongs to. */
const DELIVERY_MAX_WAIT_MS = 10 * 60_000;

/** How often it looks again while the chat is busy. */
const DELIVERY_RETRY_MS = 5_000;

/** How much of the child's report the message carries. Its chat holds the rest. */
const MAX_REPORT_CHARS = 4000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The message a finished background subagent leaves in the chat that asked. */
export function buildSubagentReport(options: {
  roleLabel: string;
  /** The name the child goes by, which is how the chat refers to it after this. */
  name: string;
  title: string;
  body: string;
  href: string;
}): string {
  const trimmed = options.body.trim();
  const body =
    trimmed.length > MAX_REPORT_CHARS
      ? `${trimmed.slice(0, MAX_REPORT_CHARS - 1)}…`
      : trimmed || "(it reported nothing)";

  // A user message, so the parent answers it the way it answers any other.
  return [
    `The ${options.roleLabel.toLowerCase()} subagent "${options.name}" is done.`,
    "",
    body,
    "",
    `It was working on: ${options.title}`,
    `Its chat is ${options.href} if you need the rest of what it did.`,
  ].join("\n");
}

/**
 * Post a finished child's report into the chat that started it.
 *
 * Never throws: the child's chat holds the result either way, so a chat that
 * never came free for it loses the wake-up, not the work.
 */
export async function deliverSubagentReport(options: {
  userId: string;
  parentSessionId: string;
  roleLabel: string;
  name: string;
  title: string;
  body: string;
  href: string;
}): Promise<void> {
  const message = buildSubagentReport(options);
  const deadline = Date.now() + DELIVERY_MAX_WAIT_MS;

  while (Date.now() < deadline) {
    try {
      await respondInChat({
        userId: options.userId,
        sessionId: options.parentSessionId,
        message,
      });
      return;
    } catch (err) {
      if (!(err instanceof ChatBusyError)) {
        console.error(
          `Failed to deliver the report of ${options.title} to chat ${options.parentSessionId}:`,
          err,
        );
        return;
      }
      await sleep(DELIVERY_RETRY_MS);
    }
  }

  console.warn(
    `Gave up delivering the report of "${options.title}" to chat ${options.parentSessionId}: ` +
      `the chat stayed busy for ${Math.round(DELIVERY_MAX_WAIT_MS / 60_000)} minutes. ` +
      "The child chat holds the result.",
  );
}

/**
 * Runs nothing and settles nothing: it keeps a detached run referenced until it
 * ends, so a long child is not left to a garbage collector's timing.
 */
const running = new Set<Promise<unknown>>();

/** Track a detached run, logging whatever it rejects with. */
export function trackDetachedSubagent(run: Promise<unknown>): void {
  const tracked = run
    .catch((err: unknown) => {
      console.error("A background subagent ended in an error:", err);
    })
    .finally(() => {
      running.delete(tracked);
    });
  running.add(tracked);
}
