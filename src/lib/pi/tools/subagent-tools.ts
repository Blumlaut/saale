/**
 * `subagent`: hand a task to a child chat and take its report.
 *
 * A subagent is an ordinary chat (see `ChatSession.parentSessionId`), so it
 * streams to whoever opens it, keeps its own transcript, raises its own
 * approval cards and can be continued by the user afterwards. The run behind it
 * is the same one a message in that chat would start (`respondInChat`), which is
 * what makes a child work with no client attached.
 *
 * The call waits for the child's turn. A chat that stops waits too: its children
 * are work of its own, and only they can be stopped from their own chat.
 *
 * The wait can be cut short. a codemode script that reaches its deadline stops
 * every call it made. so a child that outlives the call hands its report to the
 * chat as a message instead, and `subagent_read` reads its answer at any time.
 */

import { Type } from "typebox";
import { prisma } from "@/lib/db";
import { subagentChatHref } from "@/lib/chat/subagent-meta";
import { subagentNameFor } from "@/lib/chat/subagent-names";
import { defineStructuredTool, toToolResult } from "./tool-result";
import {
  MAX_SUBAGENT_DEPTH,
  SUBAGENT_ROLE_IDS,
  resolveSubagentRole,
  type SubagentRoleId,
} from "../subagent-roles";

/** How many children one chat may have running at once. */
const MAX_CONCURRENT_SUBAGENTS = 3;

/** How long a child gets before its run is stopped. */
const SUBAGENT_TIMEOUT_MS = 30 * 60_000;

/** How much of the child's report the card carries. The chat holds all of it. */
const MAX_META_REPLY = 1200;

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

/** The child's run, with the timeout that stops it going on forever. */
async function runChild(options: {
  userId: string;
  parent: { id: string };
  child: { id: string };
  role: { label: string };
  task: string;
}): Promise<string> {
  // Dynamic for the same reason as the launch's imports: the run builder reaches
  // back through `tool-registry`, which built this tool.
  const { respondInChat } = await import("@/lib/chat/respond-in-chat");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SUBAGENT_TIMEOUT_MS);
  try {
    const result = await respondInChat({
      userId: options.userId,
      sessionId: options.child.id,
      callerSessionId: options.parent.id,
      message: options.task,
      signal: controller.signal,
    });
    if (result.error) {
      throw new Error(`${options.role.label} stopped with an error: ${result.error}`);
    }
    return result.reply;
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error(
        `${options.role.label} ran past ${Math.round(SUBAGENT_TIMEOUT_MS / 60_000)} minutes and was stopped.`,
      );
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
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

export function createSubagentTools(userId: string, sessionId: string) {
  return defineStructuredTool({
    name: "subagent",
    label: "Subagent",
    description:
      "Hand a task to a child agent that works in this chat's checkout on its own. " +
      "The child is a chat of its own, with its own model run and its own transcript. " +
      "Roles: scout reads code without changing it, worker does the task and edits " +
      "files. Use it for a second opinion, a focused search, or a piece of work you " +
      "do not want in this conversation. The call waits for the child's report, or " +
      'returns at once with `background`. Every child is given a name ("Brisk Otter") ' +
      "to refer to it by, in this chat and in its report. A call a script makes has " +
      "to finish before that script's deadline: one that does not hands its report " +
      "to the chat as a message, and `subagent_read` finds it either way.",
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

      const href = subagentChatHref(parent.projectId, child.id);
      // The handle the model calls this child by, in this answer and after it.
      const name = subagentNameFor(child.id);
      // Every answer of this call carries the same block, so the card reads the
      // same whether it is the progress note, the launch or the report.
      const answer = (input: { reply: string; text: string; background?: boolean }) => ({
        value: {
          sessionId: child.id,
          name,
          role: role.id,
          title: child.title,
          reply: input.reply,
        },
        text: input.text,
        meta: {
          _saaleSubagentMeta: {
            type: "subagent" as const,
            role: role.id,
            roleLabel: role.label,
            sessionId: child.id,
            name,
            title: child.title,
            href,
            reply: input.reply.slice(0, MAX_META_REPLY),
            ...(input.background ? { background: true } : {}),
          },
        },
        details: { sessionId: child.id, role: role.id, title: child.title, href },
      });

      // The child exists, so the card can link to it and say what it is doing
      // while the call is still waiting.
      onUpdate?.(
        toToolResult(
          answer({
            reply: "",
            text: `${role.label} "${name}" is working on: ${child.title}`,
            ...(params.background ? { background: true } : {}),
          }),
        ),
      );

      /** Run the child and post what it finds into this chat, whenever it lands. */
      const reportLater = (run: Promise<string>) => {
        void (async () => {
          const { deliverSubagentReport, trackDetachedSubagent } =
            await import("@/lib/chat/subagent-report");
          trackDetachedSubagent(
            run
              .then((reply) =>
                deliverSubagentReport({
                  userId,
                  parentSessionId: parent.id,
                  roleLabel: role.label,
                  name,
                  title: child.title,
                  body: reply,
                  href,
                }),
              )
              .catch(async (err: unknown) => {
                console.error(`The ${role.label} of chat ${parent.id} failed:`, err);
                await deliverSubagentReport({
                  userId,
                  parentSessionId: parent.id,
                  roleLabel: role.label,
                  name,
                  title: child.title,
                  body: `It stopped without a report: ${errorMessage(err)}`,
                  href,
                });
              }),
          );
        })().catch((err: unknown) => {
          console.error(`Failed to queue the report of ${role.label} "${name}":`, err);
        });
      };

      if (params.background) {
        reportLater(runChild({ userId, parent, child, role, task }));

        return answer({
          reply: "",
          text:
            `${role.label} "${name}" is working in the background on: ${child.title} ` +
            "End your turn now and wait for its report, which arrives in this chat as a " +
            "message. Do not sleep or poll it: a turn that stays open keeps the report out.",
          background: true,
        });
      }

      const run = runChild({ userId, parent, child, role, task });
      const waited = abandonment(signal);
      const reply = await Promise.race([run, waited.promise]);
      waited.dispose();

      if (reply === null) {
        // Nothing is left to answer, so the child's answer goes to the chat.
        reportLater(run);
        return answer({
          reply: "",
          text:
            `The call was cut off before ${role.label} "${name}" finished: a codemode ` +
            "script reached its deadline, or the run was stopped. The child keeps " +
            "working, and its report arrives in this chat as a message when it is done. " +
            `Its chat is ${href}, and subagent_read reads its answer there.`,
        });
      }

      return answer({
        reply,
        text:
          `${role.label} "${name}" replied:\n\n${reply || "(no reply)"}\n\n` +
          "Its transcript is in that chat if you need more.",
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
 * The launch returns its child's report inside the call, which a call that was
 * cut short never delivers. This reads the child itself: its chat holds the
 * answer whether or not anything was listening for it.
 */
export function createSubagentReadTool(userId: string, sessionId: string) {
  return defineStructuredTool({
    name: "subagent_read",
    label: "Read Subagent",
    description:
      "Read this chat's subagents: the answer each last gave, and what it is doing " +
      "now. Omit `sessionId` to list them all. Use it after a call that never " +
      "returned (a codemode script that reached its deadline), or to check on a " +
      "child you started in the background.",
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
