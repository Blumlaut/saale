/**
 * Server-side orchestration for one chat turn.
 *
 * A chat's agent is prompted from two places: the SSE stream route (a message
 * the user submitted) and the `chat_respond` tool (a message an agent posted
 * into another chat). Both must build, pool, register and persist the agent
 * identically. a step missing on one path shows up as a run that never
 * reaches the DB, a client that never settles, or a generation that Stop and
 * the stream supervisor cannot see.
 *
 * The stream route keeps the parts that are about its connection (SSE
 * lifecycle, queue drain, rewinds, image loading); everything that defines
 * "a run" lives here.
 */

import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { createAgentIdleTimeout, DEFAULT_AGENT_IDLE_TIMEOUT_MS } from "@/lib/pi/agent-idle-timeout";
import { continueInterruptedTurn } from "@/lib/pi/interrupted-turn";
import type { ImageContent } from "@/lib/pi/message-replay";
import {
  createAndPool,
  get as getPoolEntry,
  getPoolKey,
  markRebuildPending,
} from "@/lib/pi/agent-pool";
import {
  createChatAgentSession,
  loadChatUserSettings,
  type ChatSessionModelConfig,
} from "@/lib/pi/chat-session-factory";
import { createChatApprovalEmitter } from "@/lib/pi/tool-approval-gate";
import { createSessionBuildContext } from "@/lib/session-context";
import { ensureReadOnlyCheckout, ensureWorktree } from "@/lib/coder/worktrees";
import { refuseArchivedRun } from "./archive";
import { TRIAGE_CHAT_ORIGIN } from "./origins";
import { clearAgentBuilding, markAgentBuilding, registerActiveSession } from "@/lib/redis";
import { publishSessionEvent, resetSessionEvents } from "@/lib/pi/session-events";
import {
  waitForPersistenceTeardown,
  wireSessionPersistence,
  unwireSessionPersistence,
} from "@/lib/pi/session-persistence";
import { submitDeferringToCompaction } from "@/lib/pi/compaction-defer";
import { clearActiveToolState } from "@/lib/chat/active-tool-state";
import { endChatRun, markChatRunInFlight } from "@/lib/chat/run-record";
import { hasWorkingSubagent } from "@/lib/chat/subagents";
import { notifyChatFinished } from "@/lib/notifications/chat-finished";
import { refreshLlamaCapsAfterLoad } from "@/lib/providers/llama";
import type { UsageKind } from "@/lib/usage/record";

/** A pooled chat agent, as the agent pool hands it out. */
export type PooledChatSession = Awaited<ReturnType<typeof createAndPool>>;

/** Optional debug logger (the stream route prefixes it with the session id). */
export type ChatRunLog = (tag: string, ...args: unknown[]) => void;

/**
 * How a run hands its work to the agent.
 *
 * `continue` picks up a turn the transcript already holds, which is how a run a
 * restart cut off carries on from where it stopped; `prompt` sends the message.
 */
export type ChatRunMode = "prompt" | "continue";

/**
 * Ensure this process has the chat's agent, building it with the chat's own
 * settings when the pool is empty.
 *
 * Everything that shapes a session's tools is fixed at creation, so this is
 * also the only place the approval gate, the user's tool exposure and the MCP
 * approval channel are attached. a second construction path that forgot one
 * of them would silently run tools unapproved.
 */
export async function ensureChatAgent(options: {
  userId: string;
  sessionId: string;
  chatSession: ChatSessionModelConfig;
  /** Resolved model; the chat's own, or the user's default when omitted. */
  model?: { provider: string; name: string } | undefined;
  log?: ChatRunLog | undefined;
}): Promise<{ entry: PooledChatSession; existedAlready: boolean }> {
  const { userId, sessionId } = options;
  const poolKey = getPoolKey(userId, sessionId);
  const existing = getPoolEntry(poolKey);

  // A chat with no model of its own follows the default in Settings, and a
  // default that changed while its agent was busy (or before the pool let the
  // agent go) leaves the build answering with the previous model. The next
  // claim rebuilds it.
  if (existing && options.model && !builtWithModel(existing, options.model)) {
    markRebuildPending(poolKey);
  }

  // An archived project chat has no checkout left to run in, and `ensureWorktree`
  // would quietly build a fresh branch for it. Every entry point comes through here.
  await refuseArchivedRun(userId, sessionId);

  // A build can take minutes (checkout, fetch, setup script) and no run is
  // registered for the chat while it happens. Hold the chat busy for it, or a
  // message sent meanwhile claims a prompt this process cannot deliver.
  await markAgentBuilding(sessionId);
  let entry: PooledChatSession;
  try {
    entry = await createAndPool(poolKey, async () => {
      options.log?.("pool", "miss. creating new agent");

      // Only on a miss: the settings and the gate they shape are baked into the
      // session, which is exactly why this is the one construction path. The
      // context holds the build's row reads; the settings below are the first.
      const sessionContext = createSessionBuildContext(userId);
      const userSettings = await loadChatUserSettings(userId, sessionContext);
      const emitApprovalRequest = createChatApprovalEmitter(sessionId);

      // A coder chat runs in its worktree and nowhere else. Building it here is
      // what keeps every entry point (browser, telegram, respond-in-chat) off the
      // repo checkout, and a failure rejects the pool creation instead of
      // falling back to the workspace. A subagent works in the checkout its
      // parent already has, so it never provisions one of its own. A triage
      // reading only reads, so it takes the project's checkout as it is.
      const worktree = options.chatSession.projectId
        ? options.chatSession.origin === TRIAGE_CHAT_ORIGIN
          ? await ensureReadOnlyCheckout(userId, options.chatSession.projectId)
          : await ensureWorktree(userId, options.chatSession.parentSessionId ?? sessionId)
        : null;

      return createChatAgentSession({
        userId,
        sessionId,
        chatSession: options.chatSession,
        ...(options.model ? { model: options.model } : {}),
        customInstructions: userSettings.customInstructions,
        coderCustomInstructions: userSettings.coderCustomInstructions,
        toolPolicies: userSettings.toolPolicies,
        approvalDecisionModel: userSettings.approvalDecisionModel,
        toolExposure: userSettings.toolExposure,
        ...(worktree ? { workspaceCwd: worktree.path, checkoutMode: worktree.mode } : {}),
        emitApprovalRequest,
        sessionContext,
      });
    });
  } finally {
    await clearAgentBuilding(sessionId);
  }

  return { entry, existedAlready: existing !== undefined };
}

/** Whether a pooled agent was built with the model this run resolved. */
function builtWithModel(
  entry: PooledChatSession,
  model: { provider: string; name: string },
): boolean {
  const built = entry.session.model;
  return built?.provider === model.provider && built?.id === model.name;
}

/**
 * Claim a chat's agent for one run: publish the generation as active (so other
 * connections observe instead of prompting, and Stop can find it), record the
 * run so a restart can resume it, clear the previous run's buffered events, and
 * wire DB persistence + stream publishing.
 *
 * The caller must have set `entry.promptInFlight` first. that is the
 * same-process double-prompt guard.
 */
export async function beginChatRun(options: {
  userId: string;
  sessionId: string;
  session: AgentSession;
  usageKind: UsageKind;
  /** The user message this run answers, for the boot pass to resume it. */
  messageId: string;
}): Promise<void> {
  const { userId, sessionId, session, usageKind, messageId } = options;

  // This run starts with no tool in flight. A previous run that died left its
  // tool bookkeeping in the DB. clearing it keeps a refresh from showing a
  // phantom "Running …" until this run's first tool starts.
  await clearActiveToolState(sessionId, userId).catch((err) => {
    console.error(`Failed to clear stale active tool state for ${sessionId}:`, err);
  });

  await markChatRunInFlight({ sessionId, userId, messageId });
  await registerActiveSession(userId, sessionId);
  await resetSessionEvents(sessionId);

  // A previous run's tracker may still be publishing `done` and
  // unsubscribing. Wait for it: wiring a fresh tracker mid-teardown would
  // leave this run unpersisted (and double-publish its events).
  await waitForPersistenceTeardown(sessionId);
  wireSessionPersistence(sessionId, userId, session, usageKind);
}

/**
 * Prompt a claimed agent and resolve when the run has fully settled
 * (`agent_settled`. after any error retry, auto-compaction, or queued
 * continuation).
 *
 * Uses `session.prompt()`. the same path the Pi TUI uses. NOT
 * `session.agent.prompt()`: the session wrapper runs the SDK's pre-prompt
 * compaction check and post-run processing. A manual /compact can still be
 * holding the session, so the prompt defers to it instead of failing.
 *
 * On failure the run is unregistered, the failure is published so connected
 * clients settle, and the buffer is cleared so a later connect can retry the
 * prompt instead of replaying the error table. Returns false.
 */
export async function dispatchChatRun(options: {
  userId: string;
  sessionId: string;
  entry: PooledChatSession;
  content: string;
  mode?: ChatRunMode | undefined;
  images?: ImageContent[] | undefined;
  /** Runs after a failed run was unregistered and published. */
  onRunFailed?: ((error: unknown) => void) | undefined;
  log?: ChatRunLog | undefined;
}): Promise<boolean> {
  const { entry } = options;
  const mode = options.mode ?? "prompt";
  options.log?.("prompt", mode === "continue" ? "continuing the turn in flight" : "sending prompt");

  // A run can go completely silent. a provider whose stream never closes after
  // the server it was talking to went away, or a tool that never returns. and
  // `session.prompt()` would then never settle. `promptInFlight` stays set, the
  // send queue sees a busy session, and the chat can never send again, which is
  // exactly the state Stop is supposed to clear. Silence is the evidence: every
  // session event resets the window, so a run that is streaming, thinking or
  // running tools is never touched.
  let rejectStall: (err: Error) => void = () => {};
  const stalled = new Promise<never>((_resolve, reject) => {
    rejectStall = reject;
  });
  const idleTimeout = createAgentIdleTimeout({
    session: entry.session,
    timeoutMs: DEFAULT_AGENT_IDLE_TIMEOUT_MS,
    label: `chat:${options.sessionId}`,
    // A child working on this chat's behalf says nothing here, and the tool
    // call that waits for it is not a stall.
    keepWaiting: () => hasWorkingSubagent(options.userId, options.sessionId),
    onTimeout: () => {
      // Not awaited: a session that will not settle must not hold the timeout.
      void Promise.resolve(entry.session.abort()).catch((err) => {
        console.error(`Failed to abort the stalled chat run for ${options.sessionId}:`, err);
      });
      rejectStall(
        new Error(
          `The generation stalled (no activity for ${Math.round(DEFAULT_AGENT_IDLE_TIMEOUT_MS / 60_000)} minutes).`,
        ),
      );
    },
  });

  try {
    const images = options.images ?? [];
    const model = entry.session.model;
    if (images.length > 0 && model && !model.input.includes("image")) {
      console.warn(
        `Dropping ${images.length} image(s) for ${model.provider}/${model.id}: the cached catalog says the model is text-only`,
      );
      await publishSessionEvent(options.sessionId, "chat_notice", {
        message: "The attached image was not sent because this model is marked as text-only.",
        type: "warning",
      }).catch((err: unknown) => {
        console.error(`Failed to publish the dropped-image notice for ${options.sessionId}:`, err);
      });
    }
    await Promise.race([
      submitDeferringToCompaction(entry.session, () => {
        if (mode === "continue") return continueInterruptedTurn(entry.session);
        return images.length > 0
          ? entry.session.prompt(options.content, { images })
          : entry.session.prompt(options.content);
      }),
      stalled,
    ]);
    entry.promptInFlight = false;
    options.log?.("prompt", "session.prompt() settled");
    if (entry.modelRuntime) {
      void refreshLlamaCapsAfterLoad(entry.modelRuntime, model).catch((err: unknown) => {
        console.error(
          `Failed to refresh llama.cpp capabilities after chat ${options.sessionId}:`,
          err,
        );
      });
    }
    // Reaches a device whose user has walked away from the conversation. Not
    // awaited: the run is over either way, and a slow push service must not
    // hold the stream open.
    void notifyChatFinished({ userId: options.userId, sessionId: options.sessionId });
    return true;
  } catch (err) {
    entry.promptInFlight = false;
    entry.lastPromptedMessageId = null;
    console.error("session.prompt() failed:", err);
    // Nothing is running any more, so nothing may keep saying it is: the
    // tracker's heartbeat would go on marking the chat active (and its run
    // record alive) between this failure and the next run.
    unwireSessionPersistence(options.sessionId);
    endChatRun(options.userId, options.sessionId).catch(console.error);
    publishSessionEvent(options.sessionId, "error", {
      message: err instanceof Error ? err.message : String(err),
    }).catch(console.error);
    publishSessionEvent(options.sessionId, "done", {}).catch(console.error);
    resetSessionEvents(options.sessionId).catch(console.error);
    options.onRunFailed?.(err);
    return false;
  } finally {
    idleTimeout.clear();
  }
}
