/**
 * The calls a script makes that the user still has to see.
 *
 * Pi reports a `codemode` call as the turn's own, and the tools its script
 * reaches run underneath it: their ids are `<script call id>/<n>`, their
 * results never reach the model, and the transcript is built from the assistant
 * message, which holds neither. A `show_file` from a script therefore delivered
 * nothing at all.
 *
 * So the calls that hand the user a file or a picture are recorded here, and the
 * session's tracker picks them up when the script's own call ends (see
 * `session-event-tracker.ts`). Process-local, for the same reason as
 * `approval-scope.ts`: the extension and the tracker run in the process that
 * awaited the run.
 */

import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { normalizeToolResult } from "./message-replay";
import { isAttachmentTool } from "./tool-infos";

/** One nested call, as much of it as the transcript needs. */
export interface NestedCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  result: string | undefined;
  isError: boolean;
}

/** How many unclaimed calls one chat may hold. A run past this has bigger problems. */
const MAX_NESTED_CALLS = 50;

/** sessionId → the calls a script made and the tracker has not claimed yet. */
const recorded = new Map<string, NestedCall[]>();

/** Record one finished nested call. */
export function recordNestedCall(sessionId: string, call: NestedCall): void {
  const calls = recorded.get(sessionId) ?? [];
  recorded.set(sessionId, calls);
  calls.push(call);
  if (calls.length > MAX_NESTED_CALLS) calls.splice(0, calls.length - MAX_NESTED_CALLS);
}

/**
 * Claim the calls nested in `parentToolCallId`.
 *
 * A script that calls a script nests deeper, and those calls match the same
 * prefix: whatever they shared is still something the user was shown.
 */
export function takeNestedCalls(sessionId: string, parentToolCallId: string): NestedCall[] {
  const calls = recorded.get(sessionId);
  if (!calls) return [];

  const prefix = `${parentToolCallId}/`;
  const taken = calls.filter((call) => call.id.startsWith(prefix));
  if (taken.length > 0) {
    const claimed = new Set(taken.map((call) => call.id));
    recorded.set(
      sessionId,
      calls.filter((call) => !claimed.has(call.id)),
    );
  }
  return taken;
}

/** Forget a chat's recorded calls. Called when a run starts. */
export function clearNestedCalls(sessionId: string): void {
  recorded.delete(sessionId);
}

/**
 * The recorder: an extension watching the calls a script makes.
 *
 * `tool_result` is the one hook every nested call passes through, and it carries
 * the arguments the script passed along with the result. Calls the user is not
 * meant to see are dropped here, so the transcript keeps saying what the script
 * did instead of listing every tool it reached for.
 */
export function createNestedCallRecorder(sessionId: string): ExtensionFactory {
  return (pi) => {
    // A run owns its calls: nothing from the previous one may ride along.
    pi.on("agent_start", () => {
      clearNestedCalls(sessionId);
    });

    pi.on("tool_result", (event) => {
      if (!event.parentToolCallId || !isAttachmentTool(event.toolName)) return undefined;
      recordNestedCall(sessionId, {
        id: event.toolCallId,
        name: event.toolName,
        args: event.input,
        result: normalizeToolResult({ content: event.content }),
        isError: event.isError,
      });
      return undefined;
    });
  };
}
