/**
 * The route half of a GitHub thread's URL: the project and the thread number
 * every issues route checks before it reaches the lib.
 */

import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { withSession } from "@/lib/chat/route";
import { parseThreadNumber } from "./issue-path";

export interface ThreadRouteContext {
  request: NextRequest;
  userId: string;
  projectId: string;
  number: number;
}

/** Run a project-thread route, or answer 401 for a stranger and 400 for a bad number. */
export function withThreadRoute(
  handler: (context: ThreadRouteContext) => Promise<Response>,
): (
  request: NextRequest,
  context: { params: Promise<{ projectId: string; number: string }> },
) => Promise<Response> {
  return withSession<{ projectId: string; number: string }>(
    async ({ request, userId, params: { projectId, number: rawNumber } }) => {
      const number = parseThreadNumber(rawNumber);
      if (number === null) {
        return NextResponse.json({ error: "Not a GitHub issue number" }, { status: 400 });
      }
      return handler({ request, userId, projectId, number });
    },
  );
}
