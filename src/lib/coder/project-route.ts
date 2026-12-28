/**
 * The route half of a project URL: the project and the viewer's access to it,
 * or a 404 for one they neither own nor share.
 */

import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { withSession } from "@/lib/chat/route";
import { resolveProjectAccess, type ProjectAccess } from "@/lib/cowork/access";

export interface ProjectRouteContext {
  request: NextRequest;
  /** The signed-in account making this request. */
  userId: string;
  projectId: string;
  /** The project and whether the viewer owns it. */
  access: ProjectAccess;
}

/** Run a project route after proving the viewer owns or was added to `projectId`. */
export function withProjectAccess(
  handler: (context: ProjectRouteContext) => Promise<Response>,
): (
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> },
) => Promise<Response> {
  return withSession<{ projectId: string }>(async ({ request, userId, params: { projectId } }) => {
    const access = await resolveProjectAccess(userId, projectId);
    if (!access) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return handler({ request, userId, projectId, access });
  });
}
