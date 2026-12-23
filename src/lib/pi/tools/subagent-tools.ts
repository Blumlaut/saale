/**
 * The subagent tools: `subagent` starts a child chat, `subagent_send` follows
 * up on one this chat already started, and `subagent_read` lists them or reads
 * one child's latest answer.
 *
 * A subagent is an ordinary chat (see `ChatSession.parentSessionId`), so it
 * streams to whoever opens it, keeps its own transcript, raises its own
 * approval cards and can be continued by the user afterwards. The run behind it
 * is the same one a message in that chat would start (`respondInChat`), which is
 * what makes a child work with no client attached.
 *
 * The waiting tools wait for the child's turn. A chat that stops waits too: its
 * children are work of its own, and only they can be stopped from their own
 * chat. The wait can be cut short: a codemode script that reaches its deadline
 * stops every call it made, so a child that outlives the call hands its report
 * to the chat as a message instead, and `subagent_read` reads its answer at
 * any time.
 */

import { Type } from "typebox";
import { prisma } from "@/lib/db";
import { chatHref } from "@/lib/chat/chat-href";
import { subagentNameFor } from "@/lib/chat/subagent-names";
import { boundSubagentReport } from "@/lib/chat/subagent-report-limit";
import { defineStructuredTool, toToolResult } from "./tool-result";
import {
  MAX_SUBAGENT_DEPTH,
  SUBAGENT_ROLE_IDS,
  resolveSubagentRole,
  type SubagentRole,
  type SubagentRoleId,
} from "../subagent-roles";

/** How many children one chat may have running at once. */
const MAX_CONCURRENT_SUBAGENTS = 3;

/** How long an interrupted child has to release its turn before the follow-up is sent. */
const INTERRUPT_RELEASE_MS = 5_000;

/** How often a follow-up retries while the interrupted turn lets go. */
const INTERRUPT_RETRY_MS = 100;

const SUBAGENT_OUTPUT_SCHEMA = Type.Object({
  sessionId: Type.String(),
  /** The name the child goes by, for referring to it in a later turn. */
  name: Type.String(),
  role: Type.String(),
  title: Type.String(),
  reply: Type.String(),
});

/** The first line of the child's title: what the task is about. */
function titleForTask(task: string, fallback: string): string {
  const line = task.replace(/\s+/g, " ").trim().slice(0, 50);
  return line || fallback;
}

/** The child a tool is acting on, and the parent it belongs to. */
interface SubagentChild {
  userId: string;
  parent: { id: string; projectId: string | null };
  child: { id: string; title: string };
  role: SubagentRole;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function childCard(ref: SubagentChild): { name: string; href: string } {
  return {
    name: subagentNameFor(ref.child.id),
    href: chatHref(ref.parent.projectId, ref.child.id),
  };
}

/**
 * The result every answer of a subagent tool carries.
 *
 * The value is what a script reads, and the meta block is what the card draws,
 * so a progress update, a background return and the final report all look the
 * same to the transcript.
 */
function childResult(
  ref: SubagentChild,
  input: { reply: string; text: string; background?: boolean; followUp?: boolean },
) {
  const { name, href } = childCard(ref);
  return {
    value: {
      sessionId: ref.child.id,
      name,
      role: ref.role.id,
      title: ref.child.title,
      reply: input.reply,
    },
    text: input.text,
    meta: {
      _saaleSubagentMeta: {
        type: "subagent" as const,
        role: ref.role.id,
        roleLabel: ref.role.label,
        sessionId: ref.child.id,
        name,
        title: ref.child.title,
        href,
        reply: boundSubagentReport(input.reply),
        ...(input.background ? { background: true } : {}),
        ...(input.followUp ? { followUp: true } : {}),
      },
    },
    details: { sessionId: ref.child.id, role: ref.role.id, title: ref.child.title, href },
  };
}

/**
 * A child turn in this process, so an interrupt can mark its ending as intended.
 *
 * A run the parent stopped with `subagent_send`'s interrupt ends without a
 * "stopped without a report" message to the chat.
 */
interface ChildTurnState {
  stoppedOnPurpose: boolean;
}

/** The turn each child is running in this process, keyed by child chat id. */
const childTurns = new Map<string, ChildTurnState>();

interface ChildTurn {
  state: ChildTurnState;
  settled: Promise<string>;
}

/** Prompt a child chat and return its reply. Retries while an interrupted turn lets go. */
async function promptChild(
  ref: SubagentChild,
  message: string,
  waitForBusyMs: number,
): Promise<string> {
  const { respondInChat, ChatBusyError } = await import("@/lib/chat/respond-in-chat");
  const deadline = Date.now() + waitForBusyMs;

  for (;;) {
    try {
      const result = await respondInChat({
        userId: ref.userId,
        sessionId: ref.child.id,
        callerSessionId: ref.parent.id,
        message,
        // A child chat answers the parent that started it.
        allowSubagent: true,
      });
      if (result.error) {
        // Keep whatever the child did write before it died.
        const partial = result.reply.trim() ? `\n\nPartial reply:\n${result.reply}` : "";
        throw new Error(`${ref.role.label} stopped with an error: ${result.error}${partial}`);
      }
      if (result.answered === false) {
        // The run settled with no assistant turn at all. Report that, rather
        // than handing the parent an empty reply that reads as an answer.
        throw new Error(`${ref.role.label} stopped without a reply: the run produced no answer.`);
      }
      return result.reply;
    } catch (err) {
      if (!(err instanceof ChatBusyError) || Date.now() >= deadline) throw err;
      await sleep(INTERRUPT_RETRY_MS);
    }
  }
}

/** Start one turn in a child and register it, so an interrupt finds it. */
function startChildTurn(ref: SubagentChild, message: string, waitForBusyMs = 0): ChildTurn {
  const state: ChildTurnState = { stoppedOnPurpose: false };
  childTurns.set(ref.child.id, state);
  const settled = promptChild(ref, message, waitForBusyMs).finally(() => {
    if (childTurns.get(ref.child.id) === state) childTurns.delete(ref.child.id);
  });
  return { state, settled };
}

/** Stop the child's current turn, and leave its ending unreported. */
async function interruptChild(ref: SubagentChild): Promise<void> {
  const running = childTurns.get(ref.child.id);
  if (running) running.stoppedOnPurpose = true;
  const { stopChatGeneration } = await import("@/lib/chat/stop-generation");
  await stopChatGeneration(ref.userId, ref.child.id);
}

/** What to tell the chat when a message found the child still on its previous turn. */
function busyMessage(ref: SubagentChild, followUp: boolean): string {
  const name = subagentNameFor(ref.child.id);
  if (!followUp) return `${name} is still working on its previous turn.`;
  return (
    `${name} is still working on its previous turn, so the message was not sent. ` +
    "Send it again with interrupt: true to stop that turn first."
  );
}

/**
 * The caller's wait ending early: a codemode script hit its deadline, or the run
 * was stopped. The tool call is gone; the child is not.
 */
function abandonment(signal: AbortSignal | undefined): {
  promise: Promise<null>;
  dispose: () => void;
} {
  let dispose = () => {};
  const promise = new Promise<null>((resolve) => {
    if (!signal) return;
    if (signal.aborted) {
      resolve(null);
      return;
    }
    const onAbort = () => resolve(null);
    signal.addEventListener("abort", onAbort, { once: true });
    dispose = () => signal.removeEventListener("abort", onAbort);
  });
  return { promise, dispose };
}

/**
 * Post a child turn's report into the parent chat whenever it lands.
 *
 * Never throws: the child's chat holds the result either way, so a chat that
 * never came free for it loses the wake-up, not the work.
 */
function reportLater(ref: SubagentChild, turn: ChildTurn, followUp: boolean): void {
  void (async () => {
    const { deliverSubagentReport, trackDetachedSubagent } =
      await import("@/lib/chat/subagent-report");
    const { name, href } = childCard(ref);
    trackDetachedSubagent(
      turn.settled
        .then((reply) =>
          deliverSubagentReport({
            userId: ref.userId,
            parentSessionId: ref.parent.id,
            roleLabel: ref.role.label,
            name,
            title: ref.child.title,
            body: reply,
            href,
          }),
        )
        .catch(async (err: unknown) => {
          if (turn.state.stoppedOnPurpose) return;
          console.error(`The ${ref.role.label} "${name}" of chat ${ref.parent.id} failed:`, err);
          const { ChatBusyError } = await import("@/lib/chat/respond-in-chat");
          const body =
            err instanceof ChatBusyError
              ? busyMessage(ref, followUp)
              : `It stopped without a report: ${errorMessage(err)}`;
          await deliverSubagentReport({
            userId: ref.userId,
            parentSessionId: ref.parent.id,
            roleLabel: ref.role.label,
            name,
            title: ref.child.title,
            body,
            href,
          });
        }),
    );
  })().catch((err: unknown) => {
    console.error(`Failed to queue the report of ${ref.role.label} "${name}":`, err);
  });
}

interface ChildTurnOptions {
  followUp: boolean;
  background?: boolean | undefined;
  signal: AbortSignal | undefined;
  onUpdate: ((result: ReturnType<typeof toToolResult>) => void) | undefined;
  /** How long the prompt retries while an interrupted child releases its turn. */
  waitForBusyMs?: number | undefined;
}

/**
 * Start a child turn and answer the tool call the way it asks: wait for the
 * reply, or hand the report to the chat once it lands.
 */
async function runChildTurn(ref: SubagentChild, message: string, options: ChildTurnOptions) {
  const { name, href } = childCard(ref);
  const { role, child } = ref;
  const followUp = options.followUp;
  const background = Boolean(options.background);

  const turn = startChildTurn(ref, message, options.waitForBusyMs);
  // The child exists, so the card can link to it and say what it is doing
  // while the call is still waiting.
  options.onUpdate?.(
    toToolResult(
      childResult(ref, {
        reply: "",
        text: followUp
          ? `Following up with ${role.label} "${name}": ${child.title}`
          : `${role.label} "${name}" is working on: ${child.title}`,
        background,
        followUp,
      }),
    ),
  );

  if (background) {
    reportLater(ref, turn, followUp);
    return childResult(ref, {
      reply: "",
      text:
        `${role.label} "${name}" is working in the background on: ${child.title} ` +
        "End your turn now and wait for its report, which arrives in this chat as a " +
        "message. Do not sleep or poll it: a turn that stays open keeps the report out.",
      background: true,
      followUp,
    });
  }

  const waited = abandonment(options.signal);
  let reply: string | null;
  try {
    reply = await Promise.race([turn.settled, waited.promise]);
  } catch (err) {
    const { ChatBusyError } = await import("@/lib/chat/respond-in-chat");
    if (err instanceof ChatBusyError) throw new Error(busyMessage(ref, followUp));
    // A child that died still reports: the call answers with the failure
    // instead of throwing, so the parent gets a result it can act on.
    const failure = errorMessage(err);
    return childResult(ref, {
      reply: failure,
      text:
        `${role.label} "${name}" stopped with an error:\n\n${failure}\n\n` +
        "Its transcript is in that chat if you need more.",
      followUp,
    });
  } finally {
    waited.dispose();
  }

  if (reply === null) {
    // Nothing is left to answer, so the child's answer goes to the chat.
    reportLater(ref, turn, followUp);
    return childResult(ref, {
      reply: "",
      text:
        `The call was cut off before ${role.label} "${name}" finished: a codemode ` +
        "script reached its deadline, or the run was stopped. The child keeps " +
        "working, and its report arrives in this chat as a message when it is done. " +
        `Its chat is ${href}, and subagent_read reads its answer there.`,
      followUp,
    });
  }

  return childResult(ref, {
    reply,
    text:
      `${role.label} "${name}" replied:\n\n${reply || "(no reply)"}\n\n` +
      "Its transcript is in that chat if you need more.",
    followUp,
  });
}

export function createSubagentTools(userId: string, sessionId: string) {
  return defineStructuredTool({
    name: "subagent",
    label: "Subagent",
    description:
      "Start a subagent: a child chat with its own model run and its own transcript, " +
      "working on a task of its own. Roles: scout reads code without changing it, " +
      'worker does the task and edits files. Every child gets a name ("Brisk Otter") ' +
      "to refer to it by, in this chat and in its report. The call waits for the " +
      "child's report, or returns at once with `background`. To send more to a child " +
      "this chat already started, use `subagent_send`. A call a script makes has to " +
      "finish before that script's deadline: one that does not hands its report to " +
      "the chat as a message, and `subagent_read` finds it either way.",
    parameters: Type.Object({
      role: Type.Union(
        SUBAGENT_ROLE_IDS.map((id) => Type.Literal(id)),
        { description: "What the child is allowed to do." },
      ),
      task: Type.String({
        description:
          "What the child should do, written as a complete instruction. It does not " +
          "see this conversation, so state everything it needs.",
      }),
      background: Type.Optional(
        Type.Boolean({
          description:
            "Return at once and let the child work on its own. Its report arrives " +
            "as a message in this chat when it is done, so end your turn after this " +
            "and wait for it: sleeping, or polling the child with waits, holds the " +
            "turn open and keeps the report out. Use it for work you do not have to " +
            "watch.",
        }),
      ),
    }),
    outputSchema: SUBAGENT_OUTPUT_SCHEMA,
    execute: async (
      _toolCallId: string,
      params: { role: SubagentRoleId; task: string; background?: boolean },
      signal: AbortSignal | undefined,
      onUpdate: ((result: ReturnType<typeof toToolResult>) => void) | undefined,
    ) => {
      const role = resolveSubagentRole(params.role);
      if (!role) throw new Error(`Unknown subagent role "${params.role}"`);

      const parent = await prisma.chatSession.findFirst({
        where: { id: sessionId, userId },
        select: {
          id: true,
          projectId: true,
          modelProvider: true,
          modelName: true,
          thinkingLevel: true,
          runDepth: true,
        },
      });
      if (!parent) throw new Error("This chat no longer exists");

      const depth = parent.runDepth + 1;
      if (depth > MAX_SUBAGENT_DEPTH) {
        throw new Error("A subagent cannot start a subagent. Do the work here.");
      }

      const running = await prisma.chatRun.count({
        where: { session: { parentSessionId: parent.id, userId } },
      });
      if (running >= MAX_CONCURRENT_SUBAGENTS) {
        throw new Error(
          `This chat already has ${running} subagents running. Wait for one to finish.`,
        );
      }

      const task = params.task.trim();
      if (!task) throw new Error("The task is empty");

      // Dynamic for the same reason as the launch's imports: the run builder
      // reaches back through `tool-registry`, which built this tool.
      const { createChatSessionRow } = await import("@/lib/chat/create-session");

      const child = await createChatSessionRow(userId, {
        title: titleForTask(task, role.label),
        toolConfig: role.toolConfig,
        modelProvider: parent.modelProvider,
        modelName: parent.modelName,
        thinkingLevel: parent.thinkingLevel,
        projectId: parent.projectId,
        parentSessionId: parent.id,
        agentRole: role.id,
        runDepth: depth,
      });

      return runChildTurn(
        {
          userId,
          parent: { id: parent.id, projectId: parent.projectId },
          child: { id: child.id, title: child.title },
          role,
        },
        task,
        { followUp: false, background: params.background, signal, onUpdate },
      );
    },
  });
}

export function createSubagentSendTool(userId: string, sessionId: string) {
  return defineStructuredTool({
    name: "subagent_send",
    label: "Message Subagent",
    description:
      "Send another message to a subagent this chat started, keeping its transcript, " +
      "and take its reply. Use it to continue a child's task or ask it what it found; " +
      "`subagent` starts a new child with no earlier context. A child still working " +
      "refuses the message unless `interrupt` stops its current turn first. The call " +
      "waits for the reply, or returns at once with `background`: its report then " +
      "arrives in this chat as a message.",
    parameters: Type.Object({
      sessionId: Type.String({
        description: "The child, as `sessionId` of a subagent call or of subagent_read.",
      }),
      message: Type.String({
        description: "What to send the child. It keeps its transcript from the task before.",
      }),
      interrupt: Type.Optional(
        Type.Boolean({
          description:
            "Stop the child's current turn first, then send this. Needed while it is " +
            "still working on its previous message.",
        }),
      ),
      background: Type.Optional(
        Type.Boolean({
          description:
            "Return at once and let the child work on its own. Its report arrives " +
            "as a message in this chat when it is done, so end your turn after this " +
            "and wait for it.",
        }),
      ),
    }),
    outputSchema: SUBAGENT_OUTPUT_SCHEMA,
    execute: async (
      _toolCallId: string,
      params: {
        sessionId: string;
        message: string;
        interrupt?: boolean;
        background?: boolean;
      },
      signal: AbortSignal | undefined,
      onUpdate: ((result: ReturnType<typeof toToolResult>) => void) | undefined,
    ) => {
      const message = params.message.trim();
      if (!message) throw new Error("The message is empty");

      const child = await prisma.chatSession.findFirst({
        where: {
          id: params.sessionId,
          parentSessionId: sessionId,
          userId,
          deletingAt: null,
        },
        select: { id: true, title: true, agentRole: true, projectId: true },
      });
      if (!child) {
        throw new Error("This chat started no subagent with that id. subagent_read lists them.");
      }
      const role = resolveSubagentRole(child.agentRole);
      if (!role) throw new Error("That chat is not a subagent this chat started");

      const ref: SubagentChild = {
        userId,
        parent: { id: sessionId, projectId: child.projectId },
        child: { id: child.id, title: child.title },
        role,
      };

      if (params.interrupt) await interruptChild(ref);

      return runChildTurn(ref, message, {
        followUp: true,
        background: params.background,
        signal,
        onUpdate,
        waitForBusyMs: params.interrupt ? INTERRUPT_RELEASE_MS : 0,
      });
    },
  });
}

/** What one read of a child reports: its row, and the answer it last gave. */
const SUBAGENT_READ_OUTPUT_SCHEMA = Type.Object({
  subagents: Type.Array(
    Type.Object({
      sessionId: Type.String(),
      name: Type.String(),
      role: Type.String(),
      roleLabel: Type.String(),
      title: Type.String(),
      /** `running`, `waiting` on a card, or `idle`. */
      status: Type.String(),
      activeToolName: Type.Union([Type.String(), Type.Null()]),
      href: Type.String(),
      /** The child's latest answer, bounded. Empty while it has none. */
      reply: Type.String(),
    }),
  ),
});

/**
 * `subagent_read`: what a child chat answered, and what it is doing now.
 *
 * The launch and follow-up returns carry the child's report inside the call,
 * which a call that was cut short never delivers. This reads the child itself:
 * its chat holds the answer whether or not anything was listening for it.
 */
export function createSubagentReadTool(userId: string, sessionId: string) {
  return defineStructuredTool({
    name: "subagent_read",
    label: "Read Subagent",
    description:
      "List this chat's subagents, or read one: its latest answer, role and what it " +
      "is doing now. Pass `sessionId` for one child, omit it to list them all. Use it " +
      "after a call that was cut off before it returned, or to check on a child " +
      "started with `background`.",
    parameters: Type.Object({
      sessionId: Type.Optional(
        Type.String({
          description: "The child to read, as `sessionId` of the list. Omit it to list them all.",
        }),
      ),
    }),
    outputSchema: SUBAGENT_READ_OUTPUT_SCHEMA,
    execute: async (_toolCallId: string, params: { sessionId?: string }) => {
      const { readSubagents } = await import("@/lib/chat/subagents");
      const readings = await readSubagents(userId, sessionId, {
        ...(params.sessionId ? { sessionId: params.sessionId } : {}),
      });

      const value = {
        subagents: readings.map((reading) => ({
          sessionId: reading.id,
          name: reading.name,
          role: reading.role,
          roleLabel: reading.roleLabel,
          title: reading.title,
          status: reading.status,
          activeToolName: reading.activeToolName,
          href: reading.href,
          reply: reading.reply,
        })),
      };

      const text =
        readings.length === 0
          ? params.sessionId
            ? "This chat started no subagent with that id. Read without one to list them."
            : "This chat has not started a subagent."
          : readings
              .map((reading) => {
                const doing = reading.activeToolName
                  ? `${reading.status}, running ${reading.activeToolName}`
                  : reading.status;
                return [
                  `${reading.name} (${reading.roleLabel.toLowerCase()}) on: ${reading.title}`,
                  `status: ${doing}`,
                  `sessionId: ${reading.id}`,
                  `chat: ${reading.href}`,
                  `answer: ${reading.reply || "(it has not answered yet)"}`,
                ].join("\n");
              })
              .join("\n\n");

      return { value, text };
    },
  });
}
