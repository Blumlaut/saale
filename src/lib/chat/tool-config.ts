/**
 * The authoritative tool config of one chat.
 *
 * Every reader — the chat prompt, the agent's tool set, the API the UI renders
 * from — asks here, so a category switched on in a project or a chat reaches
 * the model through the same layering.
 */

import { prisma } from "@/lib/db";
import { loadProjectChatDefaults } from "@/lib/coder/project-tools";
import { loadUserFeatures } from "@/lib/permissions/feature-access";
import { gateToolConfig } from "@/lib/permissions/tool-gating";
import type { SessionBuildContext } from "@/lib/session-context";
import type { ToolConfig } from "@/lib/pi/tool-categories";
import {
  resolveChatToolConfig,
  resolveProjectChatToolConfig,
  sparseToolConfig,
  type ToolConfigLayer,
} from "@/lib/pi/tool-config";

/** What the loader needs from a chat row. */
export interface ChatToolConfigSource {
  projectId: string | null;
  toolConfig: unknown;
}

export interface ChatToolConfigState {
  /** The chat's own switches, sparse. */
  overrides: ToolConfigLayer;
  /** What the chat runs with when it names no category itself, ungated. */
  base: Required<ToolConfig>;
  /** The effective config with the account's feature switches applied. */
  effective: Required<ToolConfig>;
}

async function loadAccountToolDefaults(
  userId: string,
  ctx?: SessionBuildContext,
): Promise<{ defaultToolConfig: unknown; coderToolConfig: unknown }> {
  const row = ctx
    ? await ctx.appSettings()
    : await prisma.appSettings.findUnique({
        where: { userId },
        select: { defaultToolConfig: true, coderToolConfig: true },
      });
  return {
    defaultToolConfig: row?.defaultToolConfig ?? null,
    coderToolConfig: row?.coderToolConfig ?? null,
  };
}

export async function loadChatToolConfigState(
  userId: string,
  chat: ChatToolConfigSource,
  options: { ctx?: SessionBuildContext; projectToolConfig?: unknown } = {},
): Promise<ChatToolConfigState> {
  const projectId = chat.projectId ?? null;
  const [account, projectToolConfig, features] = await Promise.all([
    loadAccountToolDefaults(userId, options.ctx),
    options.projectToolConfig !== undefined
      ? Promise.resolve(options.projectToolConfig)
      : projectId
        ? loadProjectChatDefaults(userId, projectId).then((project) => project.toolConfig)
        : Promise.resolve(null),
    loadUserFeatures(userId, options.ctx),
  ]);

  const overrides = sparseToolConfig(chat.toolConfig);
  const base = projectId
    ? resolveProjectChatToolConfig(null, projectToolConfig, account.coderToolConfig)
    : resolveChatToolConfig(null, account.defaultToolConfig);
  const resolved = projectId
    ? resolveProjectChatToolConfig(overrides, projectToolConfig, account.coderToolConfig)
    : resolveChatToolConfig(overrides, account.defaultToolConfig);

  return { overrides, base, effective: gateToolConfig(resolved, features) };
}
