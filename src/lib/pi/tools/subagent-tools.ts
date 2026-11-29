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
 */

import { Type } from "typebox";
import { prisma } from "@/lib/db";
import { subagentChatHref } from "@/lib/chat/subagent-meta";
import { defineStructuredTool } from "./tool-result";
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
  respondInChat: (input: {
    userId: string;
    sessionId: string;
    callerSessionId: string;
    message: string;
    signal: AbortSignal;
  }) => Promise<{ reply: string; error: string | null }>;
  userId: string;
  parent: { id: string };
  child: { id: string };
  role: { label: string };
  task: string;
}): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SUBAGENT_TIMEOUT_MS);
  try {
    const result = await options.respondInChat({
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
      throw new Error(`${options.role.label} ran past 30 minutes and was stopped.`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function createSubagentTools(userId: string, sessionId: string) {
  return defineStructuredTool({
    name: "subagent",
    label: "Subagent",
    description:
      "Hand a task to a child agent that works in this chat's checkout on its own, " +
      "and wait for its report. The child is a chat of its own, with its own model " +
      "run and its own transcript. Roles: scout reads code without changing it, " +
      "worker does the task and edits files. Use it for a second opinion, a focused " +
      "search, or a piece of work you do not want in this conversation.",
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
            "as a message in this chat when it is done. Use it for work you can " +
            "keep doing without.",
        }),
      ),
    }),
    outputSchema: SUBAGENT_OUTPUT_SCHEMA,
    execute: async (
      _toolCallId: string,
      params: { role: SubagentRoleId; task: string; background?: boolean },
      _signal: AbortSignal | undefined,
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

      // Both are dynamic on purpose: the run builder reaches back through
      // `tool-registry`, which built this tool.
      const { createChatSessionRow } = await import("@/lib/chat/create-session");
      const { respondInChat } = await import("@/lib/chat/respond-in-chat");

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

      if (params.background) {
        const { deliverSubagentReport, trackDetachedSubagent } =
          await import("@/lib/chat/subagent-report");
        trackDetachedSubagent(
          runChild({ respondInChat, userId, parent, child, role, task })
            .then((reply) =>
              deliverSubagentReport({
                userId,
                parentSessionId: parent.id,
                roleLabel: role.label,
                title: child.title,
                body: reply,
                href,
              }),
            )
            .catch(async (err: unknown) => {
              console.error(`The background ${role.label} of chat ${parent.id} failed:`, err);
              await deliverSubagentReport({
                userId,
                parentSessionId: parent.id,
                roleLabel: role.label,
                title: child.title,
                body: `It stopped without a report: ${errorMessage(err)}`,
                href,
              });
            }),
        );

        return {
          value: { sessionId: child.id, role: role.id, title: child.title, reply: "" },
          text:
            `${role.label} "${child.title}" is working in the background. ` +
            "Its report will arrive in this chat when it is done.",
          meta: {
            _saaleSubagentMeta: {
              type: "subagent",
              role: role.id,
              roleLabel: role.label,
              sessionId: child.id,
              title: child.title,
              href,
              reply: "",
              background: true,
            },
          },
          details: { sessionId: child.id, role: role.id, title: child.title, href },
        };
      }

      const reply = await runChild({ respondInChat, userId, parent, child, role, task });

      return {
        value: { sessionId: child.id, role: role.id, title: child.title, reply },
        text:
          `${role.label} "${child.title}" replied:\n\n${reply || "(no reply)"}\n\n` +
          "Its transcript is in that chat if you need more.",
        meta: {
          _saaleSubagentMeta: {
            type: "subagent",
            role: role.id,
            roleLabel: role.label,
            sessionId: child.id,
            title: child.title,
            href,
            reply: reply.slice(0, MAX_META_REPLY),
          },
        },
        details: { sessionId: child.id, role: role.id, title: child.title, href },
      };
    },
  });
}
