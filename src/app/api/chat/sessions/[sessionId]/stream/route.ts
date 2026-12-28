import type { NextRequest } from "next/server";
import { requireChatSessionAccess } from "@/lib/chat/access";
import { resolveChatAccess } from "@/lib/cowork/access";
import { prisma } from "@/lib/db";
import {
  claimPendingPrompt,
  getPendingPrompt,
  isSendQueueHeld,
  isSessionActive,
} from "@/lib/redis";
import { resolveChatModel } from "@/lib/pi/model-resolution";
import { get as getPoolEntry, getDispatcher, getPoolKey } from "@/lib/pi/agent-pool";
import {
  decideStaleGenerationAction,
  decideStreamAction,
  type DbMessage,
  type InterruptedRun,
  type StreamAction,
} from "@/lib/pi/stream-logic";
import { getLastBufferedEvent, isTerminalBufferedEvent } from "@/lib/pi/sse-buffer";
import { createSseHeartbeat, type SseHeartbeat } from "@/lib/pi/sse-heartbeat";
import { isClosedControllerError } from "@/lib/pi/sse-controller";
import { clearActiveToolState } from "@/lib/chat/active-tool-state";
import { countQueuedMessages, publishQueueUpdate, queueMessage } from "@/lib/chat/queue";
import { hasFinalAnswer } from "@/lib/chat/run-answer";
import {
  claimInterruptedChatRun,
  dropInterruptedChatRun,
  endChatRun,
  getChatRun,
  isRunHeartbeatStale,
} from "@/lib/chat/run-record";
import {
  createChatQueueDrain,
  dispatchPreparedChatRun,
  prepareChatRun,
  type ChatPromptTarget,
  type PreparedChatRun,
} from "@/lib/chat/run-prompt";
import { getPendingApprovals, toApprovalPayload } from "@/lib/pi/tool-approval-gate";
import { pendingSubagentApprovals } from "@/lib/chat/subagent-approvals";
import { promptContentFor } from "@/lib/chat/third-party";
import { getPendingPluginUiRequests, toPluginUiPayload } from "@/lib/plugin-ui/requests";

const SSE_HEADERS = {
  "Content-Type": "text/event-stream",
  "Cache-Control": "no-cache",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};

/**
 * Server-side SSE heartbeat interval.
 *
 * During a long tool call no stream events flow for minutes, so the
 * connection is completely idle. Idle-sniffing intermediaries (nginx
 * proxy_read_timeout, Cloudflare, load balancers) would kill it. A periodic
 * ping keeps the connection alive AND gives the client a liveness signal: its
 * watchdog force-reconnects when pings stop arriving.
 *
 * The ping is unbuffered and carries no `id:` line, so it never disturbs
 * Last-Event-ID reconnection or the replay dedupe.
 */
const SSE_HEARTBEAT_INTERVAL_MS = 15_000;
/** How often an open member stream checks that the account still has access. */
const MEMBER_ACCESS_CHECK_MS = 15_000;

/**
 * How often a connection observing someone else's generation checks that it is
 * still alive.
 *
 * The generation's liveness heartbeat (see redis.ts) expires within seconds of
 * the owning process dying, and this poll converts that into a re-decision: the
 * clients are settled, the connection closes, the browser reconnects, and the
 * fresh request resumes the unanswered message. Together they bound a restart's
 * freeze to well under a minute.
 */
const STALE_GENERATION_POLL_MS = 10_000;

/** The newest message of the conversation (queued ones are not part of it). */
async function findNewestUserMessageId(sessionId: string): Promise<string | null> {
  const message = await prisma.chatMessage.findFirst({
    where: { sessionId, role: "user", queuedAt: null },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  return message?.id ?? null;
}

/** A message a run is about to hand to the agent, with its attachments. */
async function findPromptTarget(sessionId: string, messageId: string | undefined) {
  if (!messageId) return null;
  return prisma.chatMessage.findFirst({
    where: { id: messageId, sessionId, role: "user" },
    include: { attachments: { select: { storagePath: true, mimeType: true } } },
  });
}

/**
 * GET /api/chat/sessions/:sessionId/stream. SSE streaming endpoint
 *
 * Pure observer: wires the HTTP response to the session's event stream
 * (Redis buffer replay + live pub/sub fan-out) and, when the last user
 * message is unanswered, claims and dispatches the prompt.
 *
 * No DB writes happen here. all persistence is handled by the session
 * event tracker (wired once per pooled session). Multiple clients may
 * connect concurrently (multiple tabs, reconnects, other processes); every
 * connection sees the same live stream.
 *
 * Uses Last-Event-ID for SSE-spec-compliant reconnection:
 * - Browser's EventSource automatically sends Last-Event-ID on reconnect
 * - The dispatcher replays buffered events after that ID, then forwards live
 *
 * Emits: turn_start, token, thinking, tool_pending, tool_start, tool_update,
 * tool_end, turn_end, message_saved, token_usage, compaction_start,
 * compaction_end, done, error, tool_approval_request, queue_update,
 * messages_changed, plugin_ui_request, plugin_ui_snapshot, plugin_notice,
 * plugin_status
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> },
) {
  const { sessionId } = await params;

  // ── Auth ──────────────────────────────────────────────────────────────
  const authResult = await requireChatSessionAccess(sessionId);
  if (!authResult.ok) return authResult.response;
  const chatSession = authResult.access.session;
  // Every pool, run and Redis key hangs off the account the chat belongs to,
  // even when an invited member is watching it.
  const ownerId = authResult.access.ownerId;
  const viewerId = authResult.access.viewerId;
  const memberViewer = !authResult.access.isOwner;

  // ── User settings are loaded per run by `ensureChatAgent` ─────────────

  const log = (tag: string, ...args: unknown[]) =>
    // eslint-disable-next-line no-console
    console.log(`[chat:${sessionId}] ${tag}`, ...args);

  // ── Reconnect position (SSE Last-Event-ID) ────────────────────────────
  const lastEventIdHeader = request.headers.get("last-event-id");
  const url = new URL(request.url);
  const lastEventIdQuery = url.searchParams.get("lastEventId");
  const lastEventId = lastEventIdHeader
    ? parseInt(lastEventIdHeader, 10)
    : lastEventIdQuery
      ? parseInt(lastEventIdQuery, 10)
      : -1;

  // ── Decision inputs ───────────────────────────────────────────────────
  // Queued messages (submitted while a generation ran) are not part of the
  // conversation: they are delivered by the drain below, not by the normal
  // prompt path, so they must not be mistaken for the last user message.
  //
  // The decision only needs the LAST message: one indexed lookup (the
  // [sessionId, createdAt] index, scanned backwards) instead of loading
  // every message the session has ever had, on every SSE connection. App
  // notices are skipped: they sit in the transcript, but they are not a turn.
  const lastMessage = await prisma.chatMessage.findFirst({
    where: { sessionId, queuedAt: null, role: { not: "system" } },
    orderBy: { createdAt: "desc" },
    include: {
      attachments: {
        select: { storagePath: true, mimeType: true },
      },
    },
  });

  const poolKey = getPoolKey(ownerId, sessionId);
  const pooled = getPoolEntry(poolKey);

  const [isGenerating, pendingPromptMessageId, bufferedTail, queuedCount, queueHeld, runRecord] =
    await Promise.all([
      isSessionActive(ownerId, sessionId),
      getPendingPrompt(sessionId),
      getLastBufferedEvent(sessionId),
      countQueuedMessages(sessionId),
      isSendQueueHeld(sessionId),
      getChatRun(sessionId),
    ]);
  // A finished run stays marked in the buffer so a reconnect cannot re-prompt
  // it. It is never replayed (see `liveRunEvents`), so the decision has to
  // settle the client itself.
  const bufferHasDone = bufferedTail !== null && isTerminalBufferedEvent(bufferedTail);

  // ── What the run record still owes the chat ───────────────────────────
  // A record means a run claimed a message and nothing settled it. It speaks
  // only for the newest message (a later turn overtakes an older run), and only
  // while no answer is saved: the record of a run that did answer is a leftover
  // whose delete did not land, and resuming it would answer the message twice.
  let interruptedRun: InterruptedRun | null = null;
  let hasAssistantAfterLastUser = false;
  // Anchored where this run's or this message's own turns begin. An assistant
  // turn that called tools is work in progress, so only a turn without calls
  // counts as the answer (see `hasFinalAnswer`).
  const answerAnchor =
    lastMessage?.role === "user" ? lastMessage.createdAt : (runRecord?.startedAt ?? null);
  if (answerAnchor && !isGenerating) {
    const answered = await hasFinalAnswer(sessionId, answerAnchor);
    if (lastMessage?.role === "user") hasAssistantAfterLastUser = answered;
    if (runRecord && answered) {
      // Nobody will ever settle this run: drop what it left behind, or the chat
      // carries a record that every later connection has to reason about.
      log("run", `dropping the record of an answered run (${runRecord.messageId})`);
      dropInterruptedChatRun(runRecord).catch((err) => {
        console.error(`Failed to drop the answered run of chat ${sessionId}:`, err);
      });
    }
    if (runRecord && !answered) {
      const newestUserMessageId =
        lastMessage?.role === "user" ? lastMessage.id : await findNewestUserMessageId(sessionId);
      if (newestUserMessageId === runRecord.messageId) {
        interruptedRun = {
          messageId: runRecord.messageId,
          stale: isRunHeartbeatStale(runRecord),
        };
      } else {
        log(
          "run",
          `dropping the record of run ${runRecord.messageId}: a later message owns the chat`,
        );
        dropInterruptedChatRun(runRecord).catch((err) => {
          console.error(`Failed to drop the overtaken run of chat ${sessionId}:`, err);
        });
      }
    }
  }

  const lastMessageForDecision: DbMessage | undefined = lastMessage
    ? {
        id: lastMessage.id,
        role: lastMessage.role as DbMessage["role"],
        content: lastMessage.content,
      }
    : undefined;

  let action: StreamAction = decideStreamAction({
    lastMessage: lastMessageForDecision,
    hasAssistantAfterLastUser,
    isGenerating,
    poolLastPromptedMessageId: pooled?.lastPromptedMessageId ?? null,
    pendingPromptMessageId,
    bufferHasDone,
    queueHeld,
    interruptedRun,
  });
  log("decision", `${action.type} (${action.reason}), lastEventId=${lastEventId}`);

  // ── Model resolution (prompt path only) ───────────────────────────────
  const model = await resolveChatModel(ownerId, chatSession);

  if (action.type === "prompt" && !model) {
    endChatRun(ownerId, sessionId).catch(console.error);
    log("decision", "no model configured. returning error stream");
    const encoder = new TextEncoder();
    const errorEvent = encoder.encode(
      `event: error\ndata: ${JSON.stringify({ message: "No AI model configured. Please select a model in Settings > AI & Models." })}\n\n`,
    );
    const doneEvent = encoder.encode(`event: done\ndata: {}\n\n`);
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(errorEvent);
          controller.enqueue(doneEvent);
          controller.close();
        },
      }),
      { headers: SSE_HEADERS },
    );
  }

  // ── Stream lifecycle state ────────────────────────────────────────────
  // Declared before the prompt helpers: a failed run closes the stream, and
  // the helpers are shared by the connection that prompts and by the queue
  // drain that runs after it settles.
  //
  // Client disconnects are NOT reliably signalled by `request.signal` abort
  // in Next.js route handlers. often it never fires at all. The runtime
  // always calls the source's `cancel()` when the response body stream is
  // torn down, so that hook is the source of truth. Without it, a dead
  // connection's heartbeat keeps ticking on a closed controller and throws
  // ERR_INVALID_STATE every interval.
  let streamController: ReadableStreamDefaultController | null = null;
  let heartbeat: SseHeartbeat | null = null;
  let streamClosed = false;

  // ── Stale-generation supervisor ───────────────────────────────────────
  // A connection that decided to observe a generation it does not own (another
  // tab, the Telegram worker) has no other way to learn that its owner died:
  // the buffered events replay as if it were still running, and this server's
  // heartbeats keep the transport quietly alive. Polling the generation's
  // liveness key turns that into a re-decision. settle the clients, close,
  // and let the browser's reconnect resume the unanswered message.
  let supervisorTimer: ReturnType<typeof setInterval> | null = null;
  const stopSupervisor = () => {
    if (supervisorTimer) {
      clearInterval(supervisorTimer);
      supervisorTimer = null;
    }
  };

  let memberAccessTimer: ReturnType<typeof setInterval> | null = null;

  const closeStream = () => {
    if (streamClosed) return;
    streamClosed = true;
    stopSupervisor();
    if (memberAccessTimer) {
      clearInterval(memberAccessTimer);
      memberAccessTimer = null;
    }
    heartbeat?.stop();
    if (streamController) {
      dispatcher.unsubscribe(streamController);
      try {
        streamController.close();
      } catch (err) {
        // The runtime closed the stream first (client gone). nothing left to do.
        if (!isClosedControllerError(err)) {
          console.error("Failed to close controller:", err);
        }
      }
    }
  };

  // A member who loses access to the project stops receiving the chat.
  if (memberViewer) {
    memberAccessTimer = setInterval(() => {
      resolveChatAccess(viewerId, sessionId)
        .then((access) => {
          if (!access) closeStream();
        })
        .catch((err: unknown) => {
          console.error(`Failed to recheck access to chat ${sessionId}:`, err);
        });
    }, MEMBER_ACCESS_CHECK_MS);
  }

  // ── Prompt helpers ────────────────────────────────────────────────────
  // One code path prompts every message: the message a POST claimed, and
  // every message the send queue drains afterwards (see run-prompt.ts).

  const prepareRun = (target: ChatPromptTarget, resume: boolean): Promise<PreparedChatRun | null> =>
    prepareChatRun({ userId: ownerId, chatSession, model, target, resume, log });

  const dispatchRun = (run: PreparedChatRun): Promise<boolean> =>
    dispatchPreparedChatRun({
      userId: ownerId,
      chatSession,
      run,
      log,
      onRunFailed: closeStream,
    });

  /** Deliver whatever the user queued behind the current run; never throws. */
  const drainQueue = createChatQueueDrain({
    userId: ownerId,
    chatSession,
    model,
    log,
    onRunFailed: closeStream,
  });

  // ── Prompt path: claim, pool, wire persistence ────────────────────────
  // The prompt is claimed atomically (GETDEL of the pending-prompt key) so
  // concurrent connections never double-prompt. `promptInFlight` on the pool
  // entry guards the recovery path (no pending key) within this process.
  let pendingRun: PreparedChatRun | null = null;

  if (action.type === "prompt") {
    // A resume names its message (the one whose run died, which may sit before
    // the turns that run had saved); a fresh prompt takes the last one.
    const resume = action.resume === true;
    const resumeTarget = resume
      ? await findPromptTarget(sessionId, action.messageId ?? lastMessage?.id)
      : lastMessage && lastMessage.role === "user"
        ? lastMessage
        : null;
    // The prompt carries the third-party prefix a member's message needs.
    const target = resumeTarget
      ? { ...resumeTarget, content: promptContentFor(resumeTarget, ownerId) }
      : null;

    if (!target) {
      action = { type: "done", reason: "the message to prompt is gone" };
      log("decision", "revised to done (prompt target is gone)");
    } else {
      const claim = await claimPendingPrompt(sessionId);
      // The record is claimed before a resume for the same reason a POST claims
      // its prompt: two connections in different processes must not both carry
      // the turn on, each with an agent over the same transcript.
      const ownsRun = !resume || (runRecord ? await claimInterruptedChatRun(runRecord) : false);
      if (pendingPromptMessageId === target.id && claim !== target.id) {
        // We raced another connection for the POST's pending prompt and lost.
        action = { type: "observe", reason: "prompt claim lost to another connection" };
        log("decision", `revised to observe (lost prompt claim)`);
      } else if (!ownsRun) {
        action = { type: "observe", reason: "interrupted run claimed elsewhere" };
        log("decision", "revised to observe (interrupted run claimed elsewhere)");
      } else {
        pendingRun = await prepareRun(
          { id: target.id, content: target.content, attachments: target.attachments },
          resume,
        );
        if (!pendingRun) {
          // Another connection got the run, so this one cannot hand its message
          // over. Queue it behind that run, or it sits in the conversation with
          // nothing left to answer it. Unless that run is prompting this very
          // message: then queuing it would deliver it a second time. A resume
          // is never queued either: its turn is already in the transcript, and
          // the run that holds the chat now will carry it on.
          const ownedElsewhere = getPoolEntry(poolKey)?.lastPromptedMessageId === target.id;
          if (!ownedElsewhere && !resume && (await queueMessage(sessionId, target.id))) {
            log("queue", `queued message ${target.id} behind the run in flight`);
            await publishQueueUpdate(sessionId);
          }
          action = { type: "observe", reason: "prompt already in flight" };
          log("decision", "revised to observe (prompt already in flight)");
        }
      }
    }
  }

  // ── SSE stream ────────────────────────────────────────────────────────
  const dispatcher = getDispatcher(sessionId);

  /**
   * Watch a generation this connection does not own, and recover it if it dies.
   *
   * This is the restart case: Saale is redeployed (or crashes) while a run is
   * streaming, so the run is gone but its clients are still connected, replay
   * a frozen partial stream, and would wait forever. the transport itself
   * looks perfectly healthy. Once the generation's liveness heartbeat is gone
   * and this process has no run of its own, settle every client and close the
   * stream: the browser reconnects, the fresh request re-decides with the dead
   * generation off the books, and the run record resumes the turn where it
   * stopped (see `decideStreamAction`).
   *
   * A reconnecting client is one way back to an interrupted run; the pass in
   * resume-interrupted-runs.ts is the other, for the chats nobody came back to.
   *
   * The buffered `done` check keeps a normally finished run from looking dead
   *. its client already settled from the `done` the decision emits.
   */
  const startGenerationSupervisor = () => {
    if (supervisorTimer) return;
    supervisorTimer = setInterval(() => {
      void (async () => {
        try {
          const local = getPoolEntry(poolKey);
          const bufferTail = await getLastBufferedEvent(sessionId);
          const next = decideStaleGenerationAction({
            isActiveElsewhere: await isSessionActive(ownerId, sessionId),
            localRunInFlight: local?.promptInFlight === true || local?.session.isStreaming === true,
            bufferTailIsTerminal: bufferTail !== null && isTerminalBufferedEvent(bufferTail),
          });
          // The run this connection was waiting on finished on its own. its
          // clients already settled from that event (or it is still running,
          // here or elsewhere).
          if (next === "keep-watching") return;
          if (next === "stop") {
            stopSupervisor();
            return;
          }

          log("supervisor", "observed generation is gone. settling clients and reconnecting");
          stopSupervisor();
          // Nothing is running, so nothing is running a tool: drop the
          // bookkeeping the dead run left behind before clients reload.
          await clearActiveToolState(sessionId, ownerId).catch((err) => {
            console.error(`Failed to clear stale active tool state for ${sessionId}:`, err);
          });
          if (streamController) dispatcher.emitLocal(streamController, "done", {});
          closeStream();
        } catch (err) {
          console.error(`Generation supervisor failed for session ${sessionId}:`, err);
        }
      })();
    }, STALE_GENERATION_POLL_MS);
    supervisorTimer.unref?.();
  };

  const stream = new ReadableStream({
    start(controller) {
      streamController = controller;
      let aborted = false;

      // ── Heartbeat: keep the connection alive through idle proxies and give
      //    the client's watchdog a liveness signal (see SSE_HEARTBEAT_INTERVAL_MS).
      heartbeat = createSseHeartbeat(controller, SSE_HEARTBEAT_INTERVAL_MS);

      const encoder = new TextEncoder();
      dispatcher
        .subscribe(controller, encoder, lastEventId, async (write) => {
          // ── Outstanding-work snapshots: the server's view of the approvals
          //    and plugin dialogs still waiting. They go out before the
          //    replay and live events, so a snapshot taken while a request
          //    lands cannot overwrite that request. The client replaces its
          //    local lists with these, so a card answered elsewhere cannot
          //    linger. Live events keep them in sync afterwards.
          const [pendingApprovals, subagentApprovals, pendingDialogs] = await Promise.all([
            getPendingApprovals(sessionId),
            pendingSubagentApprovals(ownerId, sessionId),
            getPendingPluginUiRequests(sessionId),
          ]);
          write("approvals_snapshot", {
            approvals: [...pendingApprovals, ...subagentApprovals].map(toApprovalPayload),
          });
          write("plugin_ui_snapshot", {
            dialogs: pendingDialogs.map(toPluginUiPayload),
          });
        })
        .then(async () => {
          if (aborted) {
            dispatcher.unsubscribe(controller);
            // The client left while its workspace was being built (a checkout
            // plus an install takes minutes, and `prepareRun` above claims the
            // prompt before the response even starts). The run is this
            // process's, not the connection's: dispatch it anyway, or the
            // claimed prompt dies with the closed tab. `promptInFlight` would
            // stay set, and every later connection would treat the chat as
            // already answered. Runs its own subscriberless stream: the events
            // land in the buffer and a returning client replays them.
            if (action.type === "prompt" && pendingRun) {
              log("stream", "client gone before dispatch. running anyway");
              void dispatchRun(pendingRun).then(drainQueue);
            }
            return;
          }

          // ── Idle: nothing to stream right now. emit done so the client
          //    settles its loading state, but KEEP the connection open: a
          //    generation started later (another tab, Telegram worker) will
          //    stream on this same connection.
          if (action.type === "done") {
            log("stream", "idle. emitting done, staying open as observer");
            dispatcher.emitLocal(controller, "done", {});

            // Recovery drain: a run that died (process restart, crash) can
            // strand messages in the send queue. Deliver them now that the
            // session is idle. and keep the connection open, the drain
            // streams through this same dispatcher.
            if (queuedCount > 0) drainQueue();
            return;
          }

          // ── Prompt: dispatch the agent, forward events via the bus ────
          // The run is dispatched here, after the subscription is in place,
          // so the client receives the live stream. When it settles, the send
          // queue drains. messages submitted during this run are delivered
          // next, in order.
          if (action.type === "prompt" && pendingRun) {
            void dispatchRun(pendingRun).then(drainQueue);
            return;
          }

          // ── Observe: waiting on a generation owned elsewhere ──────────
          // This is where a restart strands clients. the run is replayed as
          // if it were still going, so watch it and recover (see
          // startGenerationSupervisor).
          if (action.type === "observe") startGenerationSupervisor();
        })
        .catch((err) => {
          console.error("Failed to subscribe stream:", err);
          closeStream();
        });

      // ── Client disconnect: stop forwarding; the agent keeps running and
      //    other clients (and the buffer) keep receiving events. ─────────
      request.signal.addEventListener("abort", () => {
        aborted = true;
        log("client", "disconnect detected, stopping SSE forwarding (agent continues)");
        dispatcher.unsubscribe(controller);
        closeStream();
      });
    },
    cancel() {
      // Definitive client-disconnect signal: the response body stream was
      // cancelled (tab closed, navigation, network drop, watchdog reconnect).
      // `request.signal` abort often never fires in Next.js, so without this
      // hook the heartbeat would keep ticking on a closed controller and
      // spam ERR_INVALID_STATE errors every interval. and the dead client
      // would stay registered in the dispatcher, erroring on every live
      // event. Clean up both here.
      log("client", "stream cancelled, stopping SSE forwarding (agent continues)");
      if (streamController) {
        dispatcher.unsubscribe(streamController);
      }
      closeStream();
    },
  });

  return new Response(stream, { headers: SSE_HEADERS });
}
