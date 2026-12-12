import type { AgentSession } from "@earendil-works/pi-coding-agent";

/**
 * Default silence window before a Pi run is treated as stalled.
 *
 * Every session event (streamed tokens, thinking, tool execution, turns,
 * compaction) resets the window, so this is a bound on *silence*, not on total
 * run time. an actively working agent may run far longer than this.
 */
export const DEFAULT_AGENT_IDLE_TIMEOUT_MS = 10 * 60_000;

/**
 * Idle timeout for a running Pi agent session.
 *
 * Unlike a wall-clock timeout, this only fires when the session has
 * produced NO events at all for `timeoutMs` (hung model, stuck tool, dead
 * connection). Any agent activity. streamed tokens, thinking, tool
 * execution, turns, compaction. resets the window, so an actively working
 * agent can run for far longer than `timeoutMs` in total.
 *
 * Approval waits cannot outlive the window either: the approval gate
 * auto-denies after its own deadline (5 min) and the resulting tool result
 * produces events that reset the timer.
 */
export interface AgentIdleTimeout {
  /**
   * Reset the idle window. Called automatically for every session event;
   * call manually for activity that does not surface as a session event.
   */
  noteActivity(): void;
  /**
   * Stop the timer and detach from the session. Idempotent. safe to call
   * from both success and error paths. Events arriving after `clear()` do
   * not re-arm the timer.
   */
  clear(): void;
}

export interface CreateAgentIdleTimeoutOptions {
  /** The session to watch; every event it emits resets the window. */
  session: Pick<AgentSession, "subscribe">;
  /** How long the session may stay silent before it is considered stalled. */
  timeoutMs: number;
  /** Label used in log output, e.g. `telegram:${runId}`. */
  label: string;
  /**
   * Work the session cannot report yet, asked when the window runs out: a
   * subagent of this chat still working is silence with a reason. A true answer
   * re-arms the window instead of calling `onTimeout`.
   */
  keepWaiting?: (() => Promise<boolean>) | undefined;
  /**
   * Called exactly once when the session has produced no events for
   * `timeoutMs`. The helper has already detached its own listener; the
   * caller performs its own cleanup (unsubscribe, abort, reject).
   */
  onTimeout: () => void;
}

export function createAgentIdleTimeout({
  session,
  timeoutMs,
  label,
  keepWaiting,
  onTimeout,
}: CreateAgentIdleTimeoutOptions): AgentIdleTimeout {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let resetUnsub: (() => void) | undefined;

  const arm = () => {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      const stall = async () => {
        if (keepWaiting) {
          const waiting = await keepWaiting().catch((err: unknown) => {
            console.error(`${label}: failed to check for work in flight:`, err);
            return false;
          });
          if (stopped) return;
          if (waiting) {
            console.error(
              `${label}: silent for ${Math.round(timeoutMs / 1000)}s, but a subagent is working. waiting`,
            );
            arm();
            return;
          }
        }
        stopped = true;
        resetUnsub?.();
        resetUnsub = undefined;
        console.error(
          `${label}: no session events for ${Math.round(timeoutMs / 1000)}s. treating run as stalled`,
        );
        onTimeout();
      };
      void stall();
    }, timeoutMs);
  };

  const clear = () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    resetUnsub?.();
    resetUnsub = undefined;
  };

  // Every session event counts as activity and resets the window.
  resetUnsub = session.subscribe(() => {
    arm();
  });

  arm();

  return { noteActivity: arm, clear };
}
