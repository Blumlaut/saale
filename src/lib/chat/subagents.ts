/**
 * A chat's subagents, as the sidebar, the panel and the API see them.
 *
 * A child is an ordinary chat, so what a reader needs is a chat row plus the
 * two things that make it a child: the role it runs as, and where its run is.
 */

import { getPendingApprovals } from "@/lib/pi/tool-approval-gate";
import { resolveSubagentRole } from "@/lib/pi/subagent-roles";
import { getActiveSessions } from "@/lib/redis";
import { prisma } from "@/lib/db";
import { subagentChatHref } from "./subagent-meta";
import { subagentNameFor } from "./subagent-names";

/**
 * The chats a list carries. A subchat belongs to the chat that started it, so a
 * list of conversations, a project's chats or a count of them never holds one.
 */
export const LISTED_CHAT_WHERE = { parentSessionId: null } as const;

/**
 * The chats a list carries while they are live. An archived chat sits behind the
 * archive's own fold, so a count, a project's recent chats and its state never
 * speak for one.
 */
export const LIVE_CHAT_WHERE = { parentSessionId: null, archivedAt: null } as const;

/** What a child's run is doing right now. */
export type SubagentStatus = "running" | "waiting" | "idle";

export interface SubagentSummary {
  id: string;
  /** The name the agent goes by, which is what the user and the model call it. */
  name: string;
  /** The task it was given, which is also the chat's title. */
  title: string;
  /** The role id the child runs as. */
  role: string;
  roleLabel: string;
  status: SubagentStatus;
  /** The tool the child is running, while it runs one. */
  activeToolName: string | null;
  messageCount: number;
  lastActivityAt: string;
  /** The child's own page. */
  href: string;
}

/**
 * The status of one child: running while its generation is live, waiting while
 * a tool call of it sits on a card the user has not answered.
 */
export function subagentStatus(options: { running: boolean; waiting: boolean }): SubagentStatus {
  if (options.waiting) return "waiting";
  return options.running ? "running" : "idle";
}

/** The children of a chat, oldest first, the order they were started in. */
export async function listSubagents(
  userId: string,
  parentSessionId: string,
): Promise<SubagentSummary[]> {
  const parent = await prisma.chatSession.findFirst({
    where: { id: parentSessionId, userId },
    select: { projectId: true },
  });
  if (!parent) return [];

  const children = await prisma.chatSession.findMany({
    // One on its way out is gone from here at once: its row is what the fold
    // would offer to open.
    where: { parentSessionId, userId, deletingAt: null },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      title: true,
      agentRole: true,
      messageCount: true,
      lastActivityAt: true,
      activeToolName: true,
    },
  });
  if (children.length === 0) return [];

  const running = await getActiveSessions(userId);

  return Promise.all(
    children.map(async (child): Promise<SubagentSummary> => {
      const role = resolveSubagentRole(child.agentRole);
      const isRunning = running.has(child.id);
      // Only a live run can be holding a card open, so an idle child costs no
      // Redis round trip.
      const waiting = isRunning && (await getPendingApprovals(child.id).catch(() => [])).length > 0;

      return {
        id: child.id,
        name: subagentNameFor(child.id),
        title: child.title,
        role: child.agentRole ?? "",
        roleLabel: role?.label ?? "Subagent",
        status: subagentStatus({ running: isRunning, waiting }),
        activeToolName: isRunning ? child.activeToolName : null,
        messageCount: child.messageCount,
        lastActivityAt: child.lastActivityAt.toISOString(),
        href: subagentChatHref(parent.projectId, child.id),
      };
    }),
  );
}
