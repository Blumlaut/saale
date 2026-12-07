import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { getActiveSessions } from "@/lib/redis";
import { CHAT_MODES } from "@/lib/coder/checkout";
import { PROJECT_KINDS } from "@/lib/coder/project-kind";
import {
  CoderProjectError,
  createProject,
  generatingProjectIds,
  listProjects,
  reorderProjects,
  serializeCreatedProject,
  serializeProjectList,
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
 * GET /api/coder/projects: the user's projects, in the order the index shows
 * them.
 *
 * Each project carries its latest chats, which is what the landing page lists
 * under it. `isGenerating` comes from Redis, the same source the chat list uses.
 */
export async function GET() {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  try {
    const [projects, generating] = await Promise.all([
      listProjects(authResult.user.id),
      getActiveSessions(authResult.user.id),
    ]);
    // A merged pull request only says so once the forge is asked again, and the
    // list polls. The answer lands on the next poll, not this response.
    void refreshStalePullRequests(
      authResult.user.id,
      projects.flatMap((project) => project.chats),
    ).catch((err: unknown) => {
      console.error(`Failed to refresh the pull requests of ${authResult.user.id}:`, err);
    });
    return NextResponse.json(
      serializeProjectList(
        projects,
        generating,
        await generatingProjectIds(authResult.user.id, generating),
      ),
    );
  } catch (err) {
    console.error("Failed to list coder projects:", err);
    return NextResponse.json({ error: "Failed to list projects" }, { status: 500 });
  }
}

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

export async function PATCH(request: NextRequest) {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  const body = await request.json().catch((err: unknown) => {
    console.error("Unreadable coder project reorder body:", err);
    return null;
  });
  const parsed = reorderSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Expected { orderedIds: [id, ...] }" }, { status: 400 });
  }

  try {
    await reorderProjects(authResult.user.id, parsed.data.orderedIds);
    return new NextResponse(null, { status: 204 });
  } catch (err) {
    if (err instanceof CoderProjectError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("Failed to reorder coder projects:", err);
    return NextResponse.json({ error: "Failed to reorder projects" }, { status: 500 });
  }
}

/** POST /api/coder/projects: `git init` or clone, then record the project. */
export async function POST(request: NextRequest) {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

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
    const project = await createProject(authResult.user.id, parsed.data);
    return NextResponse.json(serializeCreatedProject(project), { status: 201 });
  } catch (err) {
    if (err instanceof CoderProjectError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("Failed to create a coder project:", err);
    return NextResponse.json({ error: "Failed to create the project" }, { status: 500 });
  }
}
