/**
 * The chat-route gate for a signed-in viewer who may be the owner or a member
 * of the project the chat belongs to.
 */

import { NextResponse } from "next/server";
import { getSession, requireChatSessionOwner } from "@/lib/auth";
import { resolveChatAccess, type ChatAccess } from "@/lib/cowork/access";

type ChatAccessFailure = { ok: false; response: NextResponse };

/** The chat and what the signed-in viewer may do with it, or a 401/404. */
export async function requireChatSessionAccess(
  sessionId: string,
): Promise<{ ok: true; access: ChatAccess } | ChatAccessFailure> {
  // The owner is the common case and the one route tests mock directly.
  const owner = await requireChatSessionOwner(sessionId);
  if (owner.ok) {
    return {
      ok: true,
      access: {
        session: owner.session,
        ownerId: owner.userId,
        viewerId: owner.userId,
        projectId: owner.session?.projectId ?? null,
        isOwner: true,
        canManage: true,
      },
    };
  }
  if (owner.response.status === 401) return { ok: false, response: owner.response };

  const session = await getSession();
  if (!session?.user) {
    return { ok: false, response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  }
  const access = await resolveChatAccess(session.user.id, sessionId);
  if (!access) {
    return { ok: false, response: NextResponse.json({ error: "Not found" }, { status: 404 }) };
  }
  return { ok: true, access };
}
