/**
 * What a project's chats start from.
 *
 * Kept apart from `coder-tools.ts` because that one is read in the browser for
 * the switches, and this one holds a query.
 */

import { prisma } from "@/lib/db";
import { sparseToolConfig } from "@/lib/pi/coder-tools";
import type { ToolCategoryKey } from "@/lib/pi/tool-categories";
import { normalizeProjectKind } from "./project-kind";

/** A project's tool categories, and whether it holds documents. */
export async function loadProjectChatDefaults(
  userId: string,
  projectId: string,
): Promise<{ documents: boolean; toolConfig: Partial<Record<ToolCategoryKey, boolean>> }> {
  const project = await prisma.coderProject.findFirst({
    where: { id: projectId, userId },
    select: { kind: true, toolConfig: true },
  });
  return {
    documents: project ? normalizeProjectKind(project.kind) === "docs" : false,
    toolConfig: sparseToolConfig(project?.toolConfig),
  };
}
