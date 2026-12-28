import { NextResponse } from "next/server";
import { withChatSessionAccess } from "@/lib/chat/route";
import { resolveApproval } from "@/lib/pi/tool-approval-gate";

/**
 * POST /api/chat/sessions/:sessionId/approve-tool
 *
 * Approve or deny a pending tool call.
 *
 * Body: { toolCallId: string, approved: boolean }
 */
export const POST = withChatSessionAccess(async ({ request, sessionId, canManage }) => {
  if (!canManage) {
    return NextResponse.json(
      { error: "Only the chat owner or creator can answer tool approvals" },
      { status: 403 },
    );
  }

  let body: { toolCallId?: string; approved?: boolean };
  try {
    body = await request.json();
  } catch (err) {
    console.error(`Failed to read the approval body for session ${sessionId}:`, err);
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  if (!body.toolCallId || typeof body.approved !== "boolean") {
    return NextResponse.json({ error: "Missing toolCallId or approved field" }, { status: 400 });
  }

  const resolved = await resolveApproval(sessionId, body.toolCallId, body.approved);

  if (!resolved) {
    return NextResponse.json(
      { error: "Approval request not found or already resolved" },
      { status: 404 },
    );
  }

  return NextResponse.json({ ok: true });
});
