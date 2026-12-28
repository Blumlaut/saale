import { NextResponse } from "next/server";
import { z } from "zod";
import { readJsonOrEmpty } from "@/lib/api-body";
import { withSession } from "@/lib/chat/route";
import { coworkErrorResponse } from "@/lib/coder/cowork-response";
import { withProjectAccess } from "@/lib/coder/project-route";
import { addProjectMember, listProjectMembers, projectToolCategories } from "@/lib/cowork/access";

/** The project id the route was asked about. */
type ProjectParams = { projectId: string };

/**
 * GET /api/coder/projects/:projectId/members: who owns the project, who it is
 * shared with, and the tool categories its chats start with.
 *
 * Every member of the project may read the list. Only the owner may invite.
 */
export const GET = withProjectAccess(async ({ projectId, access }) => {
  try {
    const members = await listProjectMembers(projectId);
    if (!members) return NextResponse.json({ error: "Not found" }, { status: 404 });

    // The invite warning describes the project's chats, which run as the owner.
    const toolCategories = await projectToolCategories(access.ownerId, projectId);
    return NextResponse.json({ ...members, toolCategories });
  } catch (err) {
    console.error(`Failed to list the members of project ${projectId}:`, err);
    return NextResponse.json({ error: "Could not list the members" }, { status: 500 });
  }
});

const addMemberSchema = z.object({
  /** An email address or a username, matched exactly. */
  identifier: z.string().min(1).max(200),
});

/**
 * POST /api/coder/projects/:projectId/members: add an account by email or
 * username. Only the owner may invite.
 */
export const POST = withSession<ProjectParams>(
  async ({ request, userId, params: { projectId } }) => {
    const body = await readJsonOrEmpty(request, `member invite body for project ${projectId}`);
    const parsed = addMemberSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Expected { identifier }" }, { status: 400 });
    }

    try {
      const member = await addProjectMember(userId, projectId, parsed.data.identifier);
      return NextResponse.json({ member }, { status: 201 });
    } catch (err) {
      const response = coworkErrorResponse(err);
      if (response) return response;
      console.error(`Failed to add a member to project ${projectId}:`, err);
      return NextResponse.json({ error: "Could not add the member" }, { status: 500 });
    }
  },
);
