/**
 * Drop stored model references to a provider that has been disconnected.
 *
 * A `provider:model` reference is only meaningful while the provider is
 * reachable. Every row that pins one (a chat, a job, an automation, a project's
 * triage, a setting) is cleared here so it falls back to the next model in its
 * chain instead of naming one no picker or runtime has.
 */

import { prisma } from "@/lib/db";
import { splitModelReference } from "@/lib/pi/model-ref";
import { environmentConfiguredProviders } from "@/lib/providers/environment";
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

/** How long after boot to sweep the references a removal left behind already. */
const SWEEP_DELAY_MS = 15_000;

/** Every provider a user can reach: their own rows, the global ones and the environment's. */
function reachableProviders(options: {
  userId: string | null;
  globalProviders: ReadonlySet<string>;
  ownProviders: ReadonlyMap<string, ReadonlySet<string>>;
  envProviders: ReadonlySet<string>;
}): ReadonlySet<string> {
  const providers = new Set(options.envProviders);
  for (const provider of options.globalProviders) providers.add(provider);
  if (options.userId) {
    for (const provider of options.ownProviders.get(options.userId) ?? []) providers.add(provider);
  }
  return providers;
}

/** A `provider:model` reference names a provider the account cannot reach. */
function isStaleReference(
  reference: string | null | undefined,
  reachable: ReadonlySet<string>,
): { provider: string } | null {
  const parsed = splitModelReference(reference ?? null);
  if (!parsed || reachable.has(parsed.provider)) return null;
  return { provider: parsed.provider };
}

/**
 * Remove every stored model reference whose provider no longer reaches its
 * owner.
 *
 * Deletions from now on clear their own references (see
 * `deleteConfiguredProvider`), so this is the sweep that repairs data an
 * earlier version left behind. The provider rows, environment and ownership
 * are the authority: a provider that is configured somewhere stays, even when
 * its endpoint is offline right now.
 *
 * @returns The providers whose references were cleared.
 */
export async function pruneStaleProviderReferences(): Promise<string[]> {
  const [envProviders, keys, chats, tasks, watchers, projects, appRows, adminRow] =
    await Promise.all([
      environmentConfiguredProviders(),
      prisma.providerApiKey.findMany({ select: { userId: true, provider: true } }),
      prisma.chatSession.findMany({
        where: { modelProvider: { not: null } },
        select: { userId: true, modelProvider: true },
      }),
      prisma.queueTask.findMany({
        where: { modelId: { not: null } },
        select: { userId: true, modelId: true },
      }),
      prisma.scriptWatcher.findMany({
        where: { modelId: { not: null } },
        select: { userId: true, modelId: true },
      }),
      prisma.coderProject.findMany({
        where: { triageModel: { not: null } },
        select: { userId: true, triageModel: true },
      }),
      prisma.appSettings.findMany({
        select: {
          userId: true,
          defaultModelProvider: true,
          defaultModelName: true,
          purposeModelOverrides: true,
          disabledModels: true,
          approvalDecisionModel: true,
          imageModel: true,
        },
      }),
      prisma.adminSettings.findUnique({
        where: { id: "global" },
        select: {
          globalModelProvider: true,
          globalModelName: true,
          approvalDecisionModel: true,
          imageModel: true,
          globalProviderModels: true,
        },
      }),
    ]);

  const globalProviders = new Set<string>();
  const ownProviders = new Map<string, Set<string>>();
  for (const key of keys) {
    if (key.userId === null) {
      globalProviders.add(key.provider);
      continue;
    }
    const own = ownProviders.get(key.userId) ?? new Set<string>();
    own.add(key.provider);
    ownProviders.set(key.userId, own);
  }

  const staleUsers = new Map<string, Set<string>>();
  const staleAdmin = new Set<string>();
  const reachableFor = (userId: string) => {
    const cached = reachableCache.get(userId);
    if (cached) return cached;
    const reachable = reachableProviders({ userId, globalProviders, ownProviders, envProviders });
    reachableCache.set(userId, reachable);
    return reachable;
  };
  const reachableCache = new Map<string, ReadonlySet<string>>();
  const adminReachable = reachableProviders({
    userId: null,
    globalProviders,
    ownProviders,
    envProviders,
  });

  const markStale = (provider: string, userId: string) => {
    const users = staleUsers.get(provider) ?? new Set<string>();
    users.add(userId);
    staleUsers.set(provider, users);
  };
  const markReference = (userId: string, reference: string | null | undefined) => {
    const stale = isStaleReference(reference, reachableFor(userId));
    if (stale) markStale(stale.provider, userId);
  };
  const markAdminReference = (reference: string | null | undefined) => {
    const stale = isStaleReference(reference, adminReachable);
    if (stale) staleAdmin.add(stale.provider);
  };

  for (const chat of chats) {
    if (chat.modelProvider && !reachableFor(chat.userId).has(chat.modelProvider)) {
      markStale(chat.modelProvider, chat.userId);
    }
  }
  for (const task of tasks) markReference(task.userId, task.modelId);
  for (const watcher of watchers) markReference(watcher.userId, watcher.modelId);
  for (const project of projects) markReference(project.userId, project.triageModel);
  for (const row of appRows) {
    if (row.defaultModelProvider && !reachableFor(row.userId).has(row.defaultModelProvider)) {
      markStale(row.defaultModelProvider, row.userId);
    }
    const overrides = row.purposeModelOverrides;
    if (overrides && typeof overrides === "object" && !Array.isArray(overrides)) {
      for (const entry of Object.values(overrides)) {
        const provider =
          entry && typeof entry === "object" && !Array.isArray(entry)
            ? (entry as { provider?: unknown }).provider
            : undefined;
        if (typeof provider === "string" && !reachableFor(row.userId).has(provider)) {
          markStale(provider, row.userId);
        }
      }
    }
    if (Array.isArray(row.disabledModels)) {
      for (const entry of row.disabledModels) markReference(row.userId, entry as string);
    }
    markReference(row.userId, row.approvalDecisionModel);
    markReference(row.userId, row.imageModel);
  }

  if (adminRow) {
    if (adminRow.globalModelProvider && !adminReachable.has(adminRow.globalModelProvider)) {
      staleAdmin.add(adminRow.globalModelProvider);
    }
    const switches = adminRow.globalProviderModels;
    if (switches && typeof switches === "object" && !Array.isArray(switches)) {
      for (const provider of Object.keys(switches)) {
        if (!adminReachable.has(provider)) staleAdmin.add(provider);
      }
    }
    markAdminReference(adminRow.approvalDecisionModel);
    markAdminReference(adminRow.imageModel);
  }

  const cleared = new Set<string>();
  for (const [provider, users] of staleUsers) {
    await clearProviderModelReferences(provider, { userIds: [...users] });
    cleared.add(provider);
  }
  for (const provider of staleAdmin) {
    await clearProviderModelReferences(provider, { userIds: [], admin: true });
    cleared.add(provider);
  }
  return [...cleared];
}

/**
 * Run the repair sweep once after boot, off the request path.
 *
 * Called by the server's boot hook (`src/instrumentation.ts`). Deletions clear
 * their references live, so one pass repairs the rows an earlier version left
 * behind.
 */
export function scheduleStaleReferenceSweep(): void {
  const timer = setTimeout(() => {
    void pruneStaleProviderReferences()
      .then((providers) => {
        if (providers.length > 0) {
          console.warn(`[providers] cleared stale model references for ${providers.join(", ")}`);
        }
      })
      .catch((err) => {
        console.error("Failed to sweep stale model references:", err);
      });
  }, SWEEP_DELAY_MS);
  timer.unref?.();
}
