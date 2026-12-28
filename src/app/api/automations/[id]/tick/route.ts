import { NextResponse } from "next/server";
import { previewWatcherTick, runWatcherTick } from "@/lib/watchers/tick";
import { withOwnedWatcher } from "@/lib/watchers/route";

/**
 * POST /api/automations/[id]/tick. run an automation once, now.
 *
 * Two modes, because they answer different questions:
 * - `preview: true` (the default) runs the script and reports what it returns
 *   without recording it or waking anyone. This is how a script is written: run
 *   it, look at the result, then decide to schedule it.
 * - `preview: false` is a real tick, recorded and. on a match. delivered.
 */
export const POST = withOwnedWatcher(async ({ request, id }) => {
  const body = (await request.json().catch(() => ({}))) as { preview?: boolean };

  if (body.preview === false) {
    const outcome = await runWatcherTick(id);
    return NextResponse.json({ outcome });
  }

  const outcome = await previewWatcherTick(id);
  return NextResponse.json({ outcome });
});
