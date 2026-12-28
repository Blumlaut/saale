import { NextResponse } from "next/server";
import { withSession } from "@/lib/chat/route";
import { prisma } from "@/lib/db";
import { previewScript } from "@/lib/watchers/tick";
import {
  createWatcher,
  findWatcherView,
  serializeWatcher,
  watcherViewInclude,
  WatcherInputError,
} from "@/lib/watchers/manage";

/**
 * GET /api/automations. the user's automations.
 */
export const GET = withSession(async ({ userId }) => {
  const watchers = await prisma.scriptWatcher.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    include: watcherViewInclude,
  });

  return NextResponse.json({ watchers: watchers.map(serializeWatcher) });
});

/**
 * POST /api/automations. create an automation.
 *
 * With `preview`, nothing is saved: the script is executed once so the user can
 * see what it actually returns before committing a schedule to it. That is the
 * authoring loop, and it is the user's own hand on it.
 */
export const POST = withSession(async ({ request, userId }) => {
  const body = (await request.json()) as Record<string, unknown>;

  try {
    if (body.preview === true) {
      const script = typeof body.script === "string" ? body.script : "";
      const sessionId = typeof body.sessionId === "string" ? body.sessionId : null;

      const outcome = await previewScript({ userId, script, sessionId });
      return NextResponse.json({ outcome });
    }

    const created = await createWatcher({
      userId,
      fields: {
        name: body.name,
        description: body.description,
        script: body.script,
        cronExpression: body.cronExpression,
        deliver: body.deliver,
        sessionId: body.sessionId,
        projectId: body.projectId,
        worktreeMode: body.worktreeMode,
        retentionMinutes: body.retentionMinutes,
        wakePrompt: body.wakePrompt,
        modelId: body.modelId,
        thinkingLevel: body.thinkingLevel,
        cooldownMinutes: body.cooldownMinutes,
        maxFires: body.maxFires,
        enabled: body.enabled,
      },
    });

    // Read it back so the client gets the stored row, not an echo of the input.
    const watcher = await findWatcherView(created.id);

    return NextResponse.json({ watcher: serializeWatcher(watcher) }, { status: 201 });
  } catch (err) {
    if (err instanceof WatcherInputError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    throw err;
  }
});
