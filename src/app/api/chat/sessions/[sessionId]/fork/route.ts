import { NextResponse } from "next/server";
import { z } from "zod";
import { readJsonBody } from "@/lib/api-body";
import { withSession } from "@/lib/chat/route";
import { ForkRefusedError, forkChatSession, type ForkRefusal } from "@/lib/chat/fork-session";

/** The status and sentence each refusal gets, so a fork that cannot happen says why. */
const REFUSALS: Record<ForkRefusal, { status: number; error: string }> = {
  "chat-not-found": { status: 404, error: "Not found" },
  "subagent-chat": {
    status: 409,
    error: "This chat was started by a subagent and cannot be branched",
  },
  "chat-busy": { status: 409, error: "A response is already being generated. Please wait." },
  "not-an-answer": { status: 400, error: "Pick a message the assistant wrote" },
  "no-transcript": {
    status: 409,
    error: "This chat has no saved transcript to branch from",
  },
  "fork-point-missing": {
    status: 409,
    error: "This chat's history could not be read at that message",
  },
};

/**
 * POST /api/chat/sessions/:sessionId/fork. Start a new chat from this chat's
 * conversation, up to and including one of its answers.
 */
export const POST = withSession<{ sessionId: string }>(async ({ request, params, userId }) => {
  const { sessionId } = params;

  const body = await readJsonBody(request, z.object({ messageId: z.string().min(1) }));
  if (!body.ok) return body.response;

  try {
    const forked = await forkChatSession({
      userId,
      sessionId,
      messageId: body.data.messageId,
    });
    return NextResponse.json({ ok: true, sessionId: forked.id, href: forked.href });
  } catch (err) {
    if (err instanceof ForkRefusedError) {
      const refusal = REFUSALS[err.reason];
      return NextResponse.json({ error: refusal.error }, { status: refusal.status });
    }
    console.error(`Failed to fork chat ${sessionId}:`, err);
    return NextResponse.json({ error: "Could not branch this chat" }, { status: 500 });
  }
});
