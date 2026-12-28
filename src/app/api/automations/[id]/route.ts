import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import {
  deleteWatcher,
  findWatcherView,
  serializeWatcher,
  updateWatcher,
  WatcherInputError,
} from "@/lib/watchers/manage";
import { withOwnedWatcher, withWatcherSession } from "@/lib/watchers/route";

/**
 * GET /api/automations/[id]. one automation with its recent ticks.
 */
export const GET = withOwnedWatcher(async ({ id }) => {
  const ticks = await prisma.scriptWatcherTick.findMany({
    where: { watcherId: id },
    orderBy: { createdAt: "desc" },
    take: 20,
  });

  return NextResponse.json({
    watcher: serializeWatcher(await findWatcherView(id)),
    ticks: ticks.map((tick) => ({
      id: tick.id,
      status: tick.status,
      value: tick.value,
      error: tick.error,
      output: tick.output,
      durationMs: tick.durationMs,
      callCount: tick.callCount,
      toolNames: tick.toolNames,
      sessionId: tick.sessionId,
      createdAt: tick.createdAt.toISOString(),
    })),
  });
});

/**
 * PATCH /api/automations/[id]. edit an automation.
 *
 * A new script is the one the next tick runs.
 */
export const PATCH = withOwnedWatcher(async ({ request, id, userId }) => {
  const body = (await request.json()) as Record<string, unknown>;

  try {
    const fields: Record<string, unknown> = {};
    for (const key of [
      "name",
      "description",
      "script",
      "cronExpression",
      "deliver",
      "sessionId",
      "projectId",
      "worktreeMode",
      "retentionMinutes",
      "wakePrompt",
      "modelId",
      "thinkingLevel",
      "cooldownMinutes",
      "maxFires",
      "enabled",
    ]) {
      if (key in body) fields[key] = body[key];
    }

    await updateWatcher({ id, userId, fields });

    return NextResponse.json({ watcher: serializeWatcher(await findWatcherView(id)) });
  } catch (err) {
    if (err instanceof WatcherInputError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    throw err;
  }
});

/**
 * DELETE /api/automations/[id]. remove a watcher and stop its ticks.
 */
export const DELETE = withWatcherSession(async ({ id, userId }) => {
  try {
    await deleteWatcher(id, userId);
    return NextResponse.json({ success: true });
  } catch (err) {
    if (err instanceof WatcherInputError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    throw err;
  }
});
