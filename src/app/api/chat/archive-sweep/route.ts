import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireWorkerKey } from "@/lib/auth/worker-key";
import { sweepChatArchive } from "@/lib/chat/archive-sweep";

/**
 * POST /api/chat/archive-sweep
 *
 * Internal endpoint the worker calls daily. It archives the chats of accounts
 * that asked for it, then deletes the archived ones that have been away longer
 * than their account keeps them.
 */
export async function POST(request: NextRequest) {
  const denied = requireWorkerKey(request);
  if (denied) return denied;

  try {
    const result = await sweepChatArchive();
    return NextResponse.json({ success: true, ...result });
  } catch (err) {
    console.error("[api/chat/archive-sweep] Chat archive sweep failed:", err);
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
