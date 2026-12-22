/**
 * Drop stored model references to a provider that has been disconnected.
 *
 * A `provider:model` reference is only meaningful while the provider is
 * reachable. Every row that pins one (a chat, a job, an automation, a project's
 * triage, a setting) is cleared here so it falls back to the next model in its
 * chain instead of naming one no picker or runtime has.
 */

import { prisma } from "@/lib/db";
import { clearProviderFromSettings } from "@/lib/settings/update";

/** Which accounts lose their references to the removed provider. */
export interface ProviderReferenceScope {
  /** Accounts whose references go. Omitted cleans every account except `keepUserIds`. */
  userIds?: readonly string[];
  /** Accounts left alone when cleaning every account. */
  keepUserIds?: readonly string[];
  /** Also clear the instance defaults that name the provider. */
  admin?: boolean;
}

export async function clearProviderModelReferences(
  provider: string,
  scope: ProviderReferenceScope = {},
): Promise<void> {
  const { userIds, keepUserIds = [], admin = false } = scope;
  const userWhere = userIds
    ? { userId: { in: [...userIds] } }
    : keepUserIds.length > 0
      ? { userId: { notIn: [...keepUserIds] } }
      : {};
  const modelPrefix = `${provider}:`;

  await Promise.all([
    prisma.chatSession.updateMany({
      where: { ...userWhere, modelProvider: provider },
      data: { modelProvider: null, modelName: null },
    }),
    prisma.queueTask.updateMany({
      where: { ...userWhere, modelId: { startsWith: modelPrefix } },
      data: { modelId: null },
    }),
    prisma.scriptWatcher.updateMany({
      where: { ...userWhere, modelId: { startsWith: modelPrefix } },
      data: { modelId: null },
    }),
    prisma.coderProject.updateMany({
      where: { ...userWhere, triageModel: { startsWith: modelPrefix } },
      data: { triageModel: null },
    }),
    clearProviderFromSettings({
      provider,
      ...(userIds ? { userIds } : {}),
      ...(keepUserIds.length > 0 ? { keepUserIds } : {}),
      admin,
    }),
  ]);
}
