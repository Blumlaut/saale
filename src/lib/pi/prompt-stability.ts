/**
 * Holds a session's system prompt still, so a provider keeps its cache.
 *
 * A provider caches on an exact byte prefix and the system prompt is the head of
 * it. Pi rebuilds the prompt on every request from whatever the session holds at
 * that moment, and the user's MCP servers are the part of that state which moves
 * on its own: a server that is still connecting is listed as connecting, and its
 * tools join the `codemode` catalog a second later. The head changes with it and
 * the whole conversation is processed again.
 *
 * The head stays byte-identical for the life of the session: the session waits
 * for its pending tool namespaces before its first prompt, so the sections it
 * sends describe every namespace that is going to answer, and every later prompt
 * repeats the sections of that first one.
 */

import type { ExtensionAPI, ExtensionFactory } from "@earendil-works/pi-coding-agent";

/** How long a session waits for connecting tool namespaces before its first prompt. */
export const PROMPT_SETTLE_TIMEOUT_MS = 10_000;

/**
 * Pin a session's prompt sections to the ones its first prompt carried.
 *
 * Register it after every extension that writes a section (Pi's codemode and
 * MCP extensions, and the admin's plugins), or it pins a prompt that is still
 * being written.
 */
export function createPromptStabilityExtension(
  options: { settleTimeoutMs?: number | undefined } = {},
): ExtensionFactory {
  const settleTimeoutMs = options.settleTimeoutMs ?? PROMPT_SETTLE_TIMEOUT_MS;

  return (pi: ExtensionAPI) => {
    // The MCP extension connects in its own `session_start`, before this one.
    pi.on("session_start", async () => {
      try {
        await settlePendingNamespaces(pi, settleTimeoutMs);
      } catch (err) {
        console.error("Failed to wait for the tool namespaces of a session:", err);
      }
    });

    let carried: Record<string, string> | undefined;
    pi.on("before_agent_start", (event) => {
      if (carried === undefined) {
        carried = { ...event.systemPromptOptions.sections };
        return;
      }
      event.systemPromptOptions.sections = { ...carried };
    });
  };
}

/**
 * Wait until every pending tool namespace registered its tools, its connection
 * failed, or `timeoutMs` passed. The one that is still connecting then is
 * logged, and the session starts without its tools in the prompt.
 */
async function settlePendingNamespaces(pi: ExtensionAPI, timeoutMs: number): Promise<void> {
  const pending = pi.getPendingNamespaces();
  if (pending.length === 0) return;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  const settled = Promise.allSettled(pending.map((namespace) => namespace.ready)).then(() => true);
  const finished = await Promise.race([settled, timeout]);
  clearTimeout(timer);
  if (finished) return;

  const names = pending.map((namespace) => namespace.namespace.name).join(", ");
  console.warn(
    `Tool namespaces still connecting after ${timeoutMs}ms in this session: ${names}. Their tools join the prompt once the session is rebuilt.`,
  );
}
