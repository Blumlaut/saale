/**
 * Plumbing shared by the job API routes: confirming the caller, and that the job
 * the URL names is theirs, before the route body runs.
 */

import type { NextRequest } from "next/server";
import type { QueueTask } from "@prisma/client";
import { requireJobOwner } from "@/lib/auth";

interface JobOwnerContext<P> {
  request: NextRequest;
  params: P;
  jobId: string;
  userId: string;
  job: QueueTask;
}

/** Run a job route after proving the caller owns the one in the URL. */
export function withJobOwner<P extends { jobId: string } = { jobId: string }>(
  handler: (context: JobOwnerContext<P>) => Response | Promise<Response>,
): (request: NextRequest, context: { params: Promise<P> }) => Promise<Response> {
  return async (request, context) => {
    const params = await context.params;
    const authResult = await requireJobOwner(params.jobId);
    if (!authResult.ok) return authResult.response;

    return handler({
      request,
      params,
      jobId: params.jobId,
      userId: authResult.userId,
      job: authResult.job,
    });
  };
}
