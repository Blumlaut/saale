import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { promptWriteResponse, readPromptInput } from "@/lib/prompts/route-response";
import { deletePrompt, INSTANCE_PROMPTS, updatePrompt } from "@/lib/prompts/store";

type Params = { params: Promise<{ promptId: string }> };

/** Authorize the admin and resolve the prompt the route addresses. */
async function requireSharedPrompt({ params }: Params) {
  const authResult = await requirePermission("admin", "settings");
  if (!authResult.ok) return authResult;
  const { promptId } = await params;
  return { ok: true as const, promptId };
}

/** PATCH /api/admin/shared-prompts/:promptId. Replace a prompt every account gets. */
export async function PATCH(request: NextRequest, params: Params) {
  const addressed = await requireSharedPrompt(params);
  if (!addressed.ok) return addressed.response;

  const input = await readPromptInput(request);
  if (!input.ok) return input.response;

  return promptWriteResponse(await updatePrompt(INSTANCE_PROMPTS, addressed.promptId, input.value));
}

/** DELETE /api/admin/shared-prompts/:promptId. Remove a shared prompt. */
export async function DELETE(_request: NextRequest, params: Params) {
  const addressed = await requireSharedPrompt(params);
  if (!addressed.ok) return addressed.response;

  const deleted = await deletePrompt(INSTANCE_PROMPTS, addressed.promptId);
  if (!deleted) return NextResponse.json({ error: "Prompt not found" }, { status: 404 });

  return NextResponse.json({ success: true });
}
