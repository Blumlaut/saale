/**
 * Plumbing shared by the task API routes: confirming the caller, and that the
 * task the URL names is theirs, before the route body runs.
 */

import type { NextRequest } from "next/server";
import type { Task } from "@prisma/client";
import { requireTaskOwner } from "@/lib/auth";

interface TaskOwnerContext<P> {
  request: NextRequest;
  params: P;
  id: string;
  userId: string;
  task: Task;
}

/** Run a task route after proving the caller owns the one in the URL. */
export function withTaskOwner<P extends { id: string } = { id: string }>(
  handler: (context: TaskOwnerContext<P>) => Response | Promise<Response>,
): (request: NextRequest, context: { params: Promise<P> }) => Promise<Response> {
  return async (request, context) => {
    const params = await context.params;
    const authResult = await requireTaskOwner(params.id);
    if (!authResult.ok) return authResult.response;

    return handler({
      request,
      params,
      id: params.id,
      userId: authResult.userId,
      task: authResult.task,
    });
  };
}
