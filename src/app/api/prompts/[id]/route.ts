import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth";
import { promptWriteResponse, readPromptInput } from "@/lib/prompts/route-response";
import { deletePrompt, updatePrompt, userPrompts } from "@/lib/prompts/store";

/** PATCH /api/prompts/[id]. Replace a prompt the user owns. */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  const input = await readPromptInput(request);
  if (!input.ok) return input.response;

  return promptWriteResponse(await updatePrompt(userPrompts(authResult.user.id), id, input.value));
}

/** DELETE /api/prompts/[id]. Delete a prompt the user owns. */
export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  const deleted = await deletePrompt(userPrompts(authResult.user.id), id);
  if (!deleted) return NextResponse.json({ error: "Prompt not found" }, { status: 404 });

  return NextResponse.json({ success: true });
}
