/**
 * The cards a chat's subagents are waiting on.
 *
 * A child runs out of sight, so its question is shown in the chat that started
 * it. That chat's reconnect snapshot holds these beside its own, or a reload
 * would drop a card the run is still blocked on.
 */

import { getPendingApprovals, type ApprovalRequest } from "@/lib/pi/tool-approval-gate";
import { prisma } from "@/lib/db";

export async function pendingSubagentApprovals(
  userId: string,
  parentSessionId: string,
): Promise<ApprovalRequest[]> {
  const children = await prisma.chatSession.findMany({
    where: { parentSessionId, userId, deletingAt: null },
    select: { id: true },
  });
  if (children.length === 0) return [];

  const pending = await Promise.all(
    children.map((child) =>
      getPendingApprovals(child.id).catch((err: unknown) => {
        console.error(`Failed to read the approvals of subagent ${child.id}:`, err);
        return [];
      }),
    ),
  );
  return pending.flat();
}
