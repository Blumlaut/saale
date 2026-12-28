import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { withChatSessionOwner } from "@/lib/chat/route";
import { generateShareToken, shareResponse, syncShareAccess } from "@/lib/chat/share";
import { DEFAULT_SHARE_ACCESS, SHARE_ACCESSES, type ShareAccess } from "@/lib/chat/share-access";

const shareBodySchema = z.object({
  access: z.enum(SHARE_ACCESSES).default(DEFAULT_SHARE_ACCESS),
});

/** The access level a POST asks for, or null when the body is not one. */
async function requestedAccess(request: Request): Promise<ShareAccess | null> {
  const raw = await request.text();
  if (!raw.trim()) return DEFAULT_SHARE_ACCESS;

  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch (err) {
    console.error("Failed to read the share request body:", err);
    return null;
  }

  const parsed = shareBodySchema.safeParse(payload);
  if (!parsed.success) {
    console.error("Unknown share access in request:", parsed.error.issues);
    return null;
  }

  return parsed.data.access;
}

/**
 * GET /api/chat/sessions/:sessionId/share. Get current share state.
 */
export const GET = withChatSessionOwner(async ({ session }) => {
  const access = session.shareAccess as ShareAccess;

  if (session.shared && session.shareToken) {
    return NextResponse.json({
      ok: true,
      isShared: true,
      shareUrl: `/share/${session.shareToken}`,
      access,
    });
  }

  return NextResponse.json({ ok: true, isShared: false, access });
});

/**
 * POST /api/chat/sessions/:sessionId/share. Enable sharing for a chat session.
 *
 * Returns the share URL. Idempotent: calling again returns the existing token
 * and applies the access level in the body.
 */
export const POST = withChatSessionOwner(async ({ request, sessionId, session, userId }) => {
  const access = await requestedAccess(request);
  if (!access) {
    return NextResponse.json({ error: "Unknown share access" }, { status: 400 });
  }

  // Already shared. keep the token and store the chosen access
  if (session.shared && session.shareToken) {
    const token = session.shareToken;
    await syncShareAccess(userId, sessionId, session.shareAccess, access);
    return NextResponse.json(shareResponse(token, access));
  }

  const token = generateShareToken();
  const claimed = await prisma.chatSession.updateMany({
    where: { id: sessionId, userId, shared: false },
    data: { shared: true, shareToken: token, shareAccess: access },
  });

  if (claimed.count === 0) {
    // Another request shared this chat while this one was reading it. Its token
    // is the live one; hand that back so both callers get a working link.
    const current = await prisma.chatSession.findFirst({
      where: { id: sessionId, userId },
      select: { shared: true, shareToken: true, shareAccess: true },
    });
    if (!current?.shared || !current.shareToken) {
      return NextResponse.json({ error: "The chat changed. Try sharing again." }, { status: 409 });
    }
    await syncShareAccess(userId, sessionId, current.shareAccess, access);
    return NextResponse.json(shareResponse(current.shareToken, access));
  }

  return NextResponse.json(shareResponse(token, access));
});

/**
 * DELETE /api/chat/sessions/:sessionId/share. Disable sharing for a chat session.
 *
 * Clears the share token and sets shared = false.
 */
export const DELETE = withChatSessionOwner(async ({ sessionId, userId }) => {
  await prisma.chatSession.updateMany({
    where: { id: sessionId, userId },
    data: { shared: false, shareToken: null },
  });

  return NextResponse.json({ ok: true });
});
