import { NextResponse } from "next/server";
import { compactChatSession, type CompactChatErrorCode } from "@/lib/chat/compact-chat";
import { withChatSessionAccess } from "@/lib/chat/route";

/** HTTP mapping for the compaction failure reasons. see `compactChatSession`. */
const ERROR_STATUS: Record<CompactChatErrorCode, number> = {
  "no-model": 400,
  "already-compacted": 409,
  "nothing-to-compact": 409,
  failed: 500,
};

const ERROR_CODE: Partial<Record<CompactChatErrorCode, string>> = {
  "already-compacted": "already_compacted",
  "nothing-to-compact": "nothing_to_compact",
};

/**
 * POST /api/chat/sessions/:sessionId/compact. manually compact the conversation.
 *
 * The work lives in `compactChatSession` so the `/compact` slash command
 * compacts a chat exactly the same way.
 */
export const POST = withChatSessionAccess(async ({ userId, sessionId, canManage }) => {
  if (!canManage) {
    return NextResponse.json(
      { error: "Only the chat owner or creator can compact this chat" },
      { status: 403 },
    );
  }

  const result = await compactChatSession({ userId, sessionId });
  if (!result.ok) {
    const code = ERROR_CODE[result.code];
    return NextResponse.json(
      { error: code ?? result.message, message: result.message },
      { status: ERROR_STATUS[result.code] },
    );
  }

  return NextResponse.json({ compacted: true, tokensBefore: result.tokensBefore });
});
