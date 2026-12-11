import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireWorkerKey } from "@/lib/auth/worker-key";
import { sweepWatcherChats } from "@/lib/watchers/retention";

/**
 * POST /api/automations/cleanup
 *
 * Internal endpoint the worker calls hourly. It removes the per-fire bot chats
 * whose retention window has passed and whose branch is pushed and clean, and
 * leaves every other one where it is.
 */
export async function POST(request: NextRequest) {
  const denied = requireWorkerKey(request);
  if (denied) return denied;

  try {
    const result = await sweepWatcherChats();
    return NextResponse.json({ success: true, ...result });
  } catch (err) {
    console.error("[api/automations/cleanup] Bot chat cleanup failed:", err);
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
