/**
 * Plumbing shared by the automation API routes: confirming the caller, and which
 * automation the URL names, before the route body runs.
 */

import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import type { ScriptWatcher } from "@prisma/client";
import { requireSession } from "@/lib/auth";
import { prisma } from "@/lib/db";

interface WatcherSessionContext<P> {
  request: NextRequest;
  params: P;
  id: string;
  userId: string;
}

interface OwnedWatcherContext<P> extends WatcherSessionContext<P> {
  watcher: ScriptWatcher;
}

/** Run an automation route after proving the caller is signed in. */
export function withWatcherSession<P extends { id: string } = { id: string }>(
  handler: (context: WatcherSessionContext<P>) => Response | Promise<Response>,
): (request: NextRequest, context: { params: Promise<P> }) => Promise<Response> {
  return async (request, context) => {
    const authResult = await requireSession();
    if (!authResult.ok) return authResult.response;

    const params = await context.params;
    return handler({ request, params, id: params.id, userId: authResult.user.id });
  };
}

/** Run an automation route after proving the caller owns the one in the URL. */
export function withOwnedWatcher<P extends { id: string } = { id: string }>(
  handler: (context: OwnedWatcherContext<P>) => Response | Promise<Response>,
): (request: NextRequest, context: { params: Promise<P> }) => Promise<Response> {
  return withWatcherSession(async (context) => {
    const watcher = await prisma.scriptWatcher.findFirst({
      where: { id: context.id, userId: context.userId },
    });
    if (!watcher) {
      return NextResponse.json({ error: "Automation not found" }, { status: 404 });
    }

    return handler({ ...context, watcher });
  });
}
