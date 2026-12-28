import { NextResponse } from "next/server";
import { z } from "zod";
import { withSession } from "@/lib/chat/route";
import { getActiveSessions } from "@/lib/redis";
import { CHAT_MODES } from "@/lib/coder/checkout";
import { PROJECT_KINDS } from "@/lib/coder/project-kind";
import {
  CoderProjectError,
  createProject,
  generatingProjectIds,
  listProjects,
  listSharedProjects,
  reorderProjects,
  serializeCreatedProject,
  serializeProjectList,
  sharedGenerating,
  type CoderProjectChat,
  type CoderProjectSummary,
} from "@/lib/coder/projects";
import { refreshStalePullRequests } from "@/lib/coder/pull-request";

/**
 * The user's coder projects.
 *
 * `name` is what the user reads; the slug, the directory and the branch all
 * derive from it in the lib. A clone URL must not carry whitespace, since it
 * reaches a shell inside the container. `chatMode`, `defaultBranch` and
 * `setupScript` are what the setup flow asks before the first chat exists.
 */
const createProjectSchema = z.object({
  name: z.string().min(1).max(100),
  kind: z.enum(PROJECT_KINDS).optional(),
  cloneUrl: z
    .string()
    .min(1)
    .max(2048)
    .refine((value) => !/\s/.test(value), "A clone URL cannot contain whitespace")
    .optional(),
  chatMode: z.enum(CHAT_MODES).optional(),
  defaultBranch: z.string().min(1).max(200).optional(),
  setupScript: z.string().nullable().optional(),
  /** Tool categories by key, sparse: only the ones the setup flow turned on or off. */
  toolConfig: z.record(z.string(), z.boolean()).optional(),
});

/**
 * The chats of each workspace owner, since a chat's pull request is read as the
 * account the workspace belongs to.
 */
function chatsByOwner(
  viewerId: string,
  projects: CoderProjectSummary[],
  sharedProjects: CoderProjectSummary[],
): Map<string, CoderProjectChat[]> {
  const byOwner = new Map<string, CoderProjectChat[]>();
  const add = (ownerId: string, chats: CoderProjectChat[]): void => {
    if (chats.length === 0) return;
    byOwner.set(ownerId, [...(byOwner.get(ownerId) ?? []), ...chats]);
  };

  add(
    viewerId,
    projects.flatMap((project) => project.chats),
  );
  for (const project of sharedProjects) {
    if (project.ownerId) add(project.ownerId, project.chats);
  }
  return byOwner;
}

/**
 * GET /api/coder/projects: the user's projects, in the order the index shows
 * them, and the ones other accounts shared with them.
 *
 * Each project carries its latest chats, which is what the landing page lists
 * under it. `isGenerating` comes from Redis, the same source the chat list uses,
 * read per workspace: a shared project's chats belong to its owner.
 */
export const GET = withSession(async ({ userId }) => {
  try {
    const [projects, sharedProjects, generating] = await Promise.all([
      listProjects(userId),
      listSharedProjects(userId),
      getActiveSessions(userId),
    ]);

    const shared = await sharedGenerating(sharedProjects);
    const generatingChats = new Set([...generating, ...shared.generating]);
    const generatingProjects = new Set([
      ...(await generatingProjectIds(userId, generating)),
      ...shared.generatingProjects,
    ]);

    // A merged pull request only says so once the forge is asked again, and the
    // list polls. The answer lands on the next poll, not this response.
    for (const [ownerId, chats] of chatsByOwner(userId, projects, sharedProjects)) {
      void refreshStalePullRequests(ownerId, chats).catch((err: unknown) => {
        console.error(`Failed to refresh the pull requests of ${ownerId}:`, err);
      });
    }

    return NextResponse.json(
      serializeProjectList(projects, generatingChats, generatingProjects, sharedProjects),
    );
  } catch (err) {
    console.error("Failed to list coder projects:", err);
    return NextResponse.json({ error: "Failed to list projects" }, { status: 500 });
  }
});

/**
 * PATCH /api/coder/projects: the index's order, as the drag produced it.
 *
 * `orderedIds` carries every project id the user owns, exactly once, in the
 * display order. A stale view that is missing or duplicated ids is refused
 * whole, so the client reloads and retries instead of half-applying it.
 */
const reorderSchema = z.object({
  orderedIds: z.array(z.string().min(1).max(100)).max(1000),
});

export const PATCH = withSession(async ({ request, userId }) => {
  const body = await request.json().catch((err: unknown) => {
    console.error("Unreadable coder project reorder body:", err);
    return null;
  });
  const parsed = reorderSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Expected { orderedIds: [id, ...] }" }, { status: 400 });
  }

  try {
    await reorderProjects(userId, parsed.data.orderedIds);
    return new NextResponse(null, { status: 204 });
  } catch (err) {
    if (err instanceof CoderProjectError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("Failed to reorder coder projects:", err);
    return NextResponse.json({ error: "Failed to reorder projects" }, { status: 500 });
  }
});

/** POST /api/coder/projects: `git init` or clone, then record the project. */
export const POST = withSession(async ({ request, userId }) => {
  const body = await request.json().catch((err: unknown) => {
    console.error("Unreadable coder project request body:", err);
    return null;
  });
  const parsed = createProjectSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          "Expected { name, kind?, cloneUrl?, chatMode?, defaultBranch?, setupScript?, toolConfig? }",
      },
      { status: 400 },
    );
  }

  try {
    const project = await createProject(userId, parsed.data);
    return NextResponse.json(serializeCreatedProject(project), { status: 201 });
  } catch (err) {
    if (err instanceof CoderProjectError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("Failed to create a coder project:", err);
    return NextResponse.json({ error: "Failed to create the project" }, { status: 500 });
  }
});
