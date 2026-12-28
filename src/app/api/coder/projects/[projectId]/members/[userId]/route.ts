import { NextResponse } from "next/server";
import { withSession } from "@/lib/chat/route";
import { coworkErrorResponse } from "@/lib/coder/cowork-response";
import { removeProjectMember } from "@/lib/cowork/access";

/** The project and the member the route was asked about. */
type MemberParams = { projectId: string; userId: string };

/**
 * DELETE /api/coder/projects/:projectId/members/:userId
 *
 * The owner removes a member, or a member leaves the project themselves.
 */
export const DELETE = withSession<MemberParams>(
  async ({ userId: actorId, params: { projectId, userId: memberId } }) => {
    try {
      await removeProjectMember(actorId, projectId, memberId);
      return new NextResponse(null, { status: 204 });
    } catch (err) {
      const response = coworkErrorResponse(err);
      if (response) return response;
      console.error(`Failed to remove member ${memberId} from project ${projectId}:`, err);
      return NextResponse.json({ error: "Could not remove the member" }, { status: 500 });
    }
  },
);
