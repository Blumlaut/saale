/**
 * Read and write Saale settings through the property registry.
 *
 * This module is the only writer of `AppSettings` and `AdminSettings`: both the
 * agent's settings tools and the settings API routes go through it, so a
 * setting cannot be stored without passing the registry's validation, and a
 * setting that feeds a pooled agent session is never written without the
 * session being rebuilt.
 *
 * Scope is re-checked here, not only in the tool: an admin property is refused
 * for a caller whose role holds no admin access, whatever path reached this
 * function.
 */

import { prisma } from "@/lib/db";
import { Prisma, type AdminSettings, type AppSettings } from "@prisma/client";
import { evictAllSessions, evictUserSessions } from "@/lib/pi/agent-pool";
import { clampToInstanceWindow } from "@/lib/chat/archive-settings";
import { readInstanceRetentionDays } from "@/lib/chat/archive-window";
import { isAdminUser } from "@/lib/permissions/check";
import { withRefreshLock } from "@/lib/refresh-lock";
import { splitModelReference } from "@/lib/pi/model-ref";
import { normalizeFeatureOverrides, type FeatureOverrides } from "@/lib/permissions/features";
import {
  ADMIN_PROPERTIES,
  coveredColumns,
  findProperty,
  propertiesForColumns,
  USER_PROPERTIES,
  type Property,
  type PropertyScope,
} from "./properties";
import { newId } from "@/lib/ids";

/** A rejected settings change (unknown key, invalid value, wrong scope). */
export class SettingsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SettingsError";
  }
}

/** A property and its current value, as handed to the model. */
export interface PropertyView {
  key: string;
  /** Coarse bucket the property belongs to (`models`, `tools`, `admin`, …). */
  group: string;
  label: string;
  description: string;
  scope: PropertyScope;
  value: unknown;
  values?: readonly string[];
}

/** Optional filter for `listSettings`. */
export interface SettingsFilter {
  /** Key prefix (`models`, `tools.category.email`), matching a key or its parent path. */
  group?: string;
  /** An exact key. */
  key?: string;
}

// ─── Access ──────────────────────────────────────────────────────────────────

/** Whether the user is an admin. Read per call. a role can change. */
export { isAdminUser };

// ─── Rows ────────────────────────────────────────────────────────────────────

/** The user's settings row, created with defaults on first use. */
export async function ensureUserSettings(userId: string): Promise<AppSettings> {
  return prisma.appSettings.upsert({
    where: { userId },
    create: { id: newId(), userId },
    update: {},
  });
}

/** The global admin settings row, created with defaults on first use. */
export async function ensureAdminSettings(): Promise<AdminSettings> {
  return prisma.adminSettings.upsert({
    where: { id: "global" },
    create: { id: "global" },
    update: {},
  });
}

/**
 * The global admin settings row as it is, or `null` on an instance no admin has
 * opened yet. Public pages read branding through this. a page view must not
 * write a row.
 */
export async function readAdminSettings(): Promise<AdminSettings | null> {
  return prisma.adminSettings.findUnique({ where: { id: "global" } });
}

// ─── Views ───────────────────────────────────────────────────────────────────

/** A property bound to the row type of its own scope. */
type RowProperty<Row> = Property & {
  read: (row: Row) => unknown;
  write: (row: Row, value: unknown) => object;
};

function propertyView<Row>(
  property: RowProperty<Row>,
  row: Row,
  scope: PropertyScope,
): PropertyView {
  return {
    key: property.key,
    group: property.group,
    label: property.label,
    description: property.description,
    scope,
    value: property.read(row),
    ...(property.values ? { values: property.values } : {}),
  };
}

/** Whether a property matches a filter (no filter matches everything). */
function matchesFilter(property: Property, filter: SettingsFilter | undefined): boolean {
  if (!filter) return true;
  if (filter.key) return property.key === filter.key;
  if (filter.group) {
    return property.key === filter.group || property.key.startsWith(`${filter.group}.`);
  }
  return true;
}

// ─── Reads ───────────────────────────────────────────────────────────────────

/**
 * Every property the caller may see, with current values.
 *
 * Admin properties are included only for admins. a regular user must not even
 * discover the global settings.
 */
export async function listSettings(
  userId: string,
  filter?: SettingsFilter,
): Promise<PropertyView[]> {
  const results: PropertyView[] = [];

  const userRow = await ensureUserSettings(userId);
  for (const property of USER_PROPERTIES) {
    if (matchesFilter(property, filter)) results.push(propertyView(property, userRow, "user"));
  }

  if (await isAdminUser(userId)) {
    const adminRow = await ensureAdminSettings();
    for (const property of ADMIN_PROPERTIES) {
      if (matchesFilter(property, filter)) results.push(propertyView(property, adminRow, "admin"));
    }
  }

  return results;
}

// ─── Validation ──────────────────────────────────────────────────────────────

/** Validate a value against its property (null means "restore the default"). */
function assertValid(property: Property, value: unknown): void {
  const result = property.schema.safeParse(value);
  if (result.success) return;
  const message = result.error.issues.map((issue) => issue.message).join("; ");
  throw new SettingsError(`Invalid value for "${property.key}": ${message}`);
}

/**
 * Bring an account's retention inside the instance's window, when the write
 * carries it. The registry cannot reach the admin row from a user property's
 * `write`, so the ceiling is applied here. A 0 stays 0: it follows the instance.
 */
async function withinInstanceWindow<T extends object>(data: T): Promise<T> {
  const days = (data as { archivedRetentionDays?: unknown }).archivedRetentionDays;
  if (typeof days !== "number") return data;
  const ceiling = await readInstanceRetentionDays();
  return { ...data, archivedRetentionDays: clampToInstanceWindow(days, ceiling) };
}

/** Structural equality good enough for change detection (`true` = unchanged). */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Whether two policy maps hold the same entries, whatever their order. */
function samePolicies(a: unknown, b: unknown): boolean {
  const entries = (value: unknown) =>
    Object.entries(value && typeof value === "object" ? value : {}).sort(([left], [right]) =>
      left.localeCompare(right),
    );
  return sameValue(entries(a), entries(b));
}

// ─── Writes: one property (the agent path) ───────────────────────────────────

/**
 * Set one property to a value (or back to its default, with `null`).
 *
 * @throws {SettingsError} When the key is unknown, the value is invalid, or an
 *   admin property is set by a non-admin.
 */
export async function setSetting(
  userId: string,
  key: string,
  value: unknown,
): Promise<PropertyView> {
  const property = findProperty(key);
  if (!property) {
    throw new SettingsError(`Unknown setting "${key}". Use settings_list to see the valid keys.`);
  }

  if (value !== null) assertValid(property, value);

  if (property.scope === "admin") {
    if (!(await isAdminUser(userId))) {
      throw new SettingsError(
        `"${key}" is an admin setting and can only be changed by an administrator.`,
      );
    }
    return withRefreshLock("settings:admin", async () => {
      const row = await ensureAdminSettings();
      const updated = await prisma.adminSettings.update({
        where: { id: "global" },
        data: property.write(row, value),
      });
      // A global setting feeds every tenant's session (the global plugins), or at
      // least the acting admin's own pooled sessions.
      if (property.apply === "allSessions") await evictAllSessions();
      else if (property.apply === "sessions") await evictUserSessions(userId);
      return propertyView(property, updated, "admin");
    });
  }

  return withRefreshLock(`settings:user:${userId}`, async () => {
    const row = await ensureUserSettings(userId);
    const updated = await prisma.appSettings.update({
      where: { userId },
      data: await withinInstanceWindow(property.write(row, value)),
    });

    // A pooled agent session fixes its model, tools and system prompt when it
    // is built, so a change to any of those stays invisible until it is evicted.
    // In-flight sessions are skipped by the pool (disposing one aborts its run),
    // which includes the session the calling agent is running in.
    if (property.apply === "sessions") await evictUserSessions(userId);

    return propertyView(property, updated, "user");
  });
}

// ─── Writes: a column patch (the settings API path) ──────────────────────────

/** Keep only the patch entries that name a column some property owns. */
function pickCovered(
  scope: PropertyScope,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const allowed = new Set(coveredColumns(scope));
  const picked: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (allowed.has(key)) picked[key] = value;
  }
  return picked;
}

/** Validate a property's value from the candidate row and fold its canonical write into the patch. */
function foldProperty<Row extends object>(
  property: RowProperty<Row>,
  candidate: Row,
  working: Row,
  update: Record<string, unknown>,
): unknown {
  const leaf = property.read(candidate);
  if (leaf !== null && leaf !== undefined) assertValid(property, leaf);
  const written = property.write(working, leaf ?? null);
  Object.assign(update, written);
  Object.assign(working, written);
  return leaf;
}

/** Whether a property's value differs from what the stored row holds. */
function propertyChanged<Row extends object>(
  property: RowProperty<Row>,
  current: Row,
  leaf: unknown,
): boolean {
  return !sameValue(property.read(current), leaf);
}

/**
 * Apply a column-keyed patch. the shape the settings UI sends.
 *
 * Each touched column is traced back to the properties that own it: the
 * property's own `read` projects a value out of the patched row, the schema
 * validates it, and the property's `write` produces the canonical, sparse
 * column value. Properties that share a column (every tool category writes
 * `defaultToolConfig`) fold onto an evolving row so they cannot clobber each
 * other.
 *
 * @throws {SettingsError} When a value fails validation.
 */
export async function applyUserSettingsPatch(
  userId: string,
  patch: Record<string, unknown>,
): Promise<AppSettings> {
  const picked = pickCovered("user", patch);
  return withRefreshLock(`settings:user:${userId}`, async () => {
    const current = await ensureUserSettings(userId);
    if (Object.keys(picked).length === 0) return current;

    const candidate = { ...current, ...picked } as AppSettings;
    const update: Record<string, unknown> = {};
    // Start from the patched row so each property's `write` normalizes the value
    // the client sent (and a layout keeps the order it was sent in), then fold
    // the canonical writes so properties sharing a column don't clobber each
    // other.
    const working = { ...candidate } as AppSettings;
    let evicts = false;

    for (const property of propertiesForColumns("user", Object.keys(picked))) {
      const leaf = foldProperty(property, candidate, working, update);
      if (property.apply === "sessions" && propertyChanged(property, current, leaf)) evicts = true;
    }

    const settings = await prisma.appSettings.update({
      where: { userId },
      data: await withinInstanceWindow(update),
    });
    // The registry knows the catalog's tools, so a policy stored for an MCP tool
    // is invisible to every property above: the column itself is the evidence.
    if (
      picked.toolPolicies !== undefined &&
      !samePolicies(current.toolPolicies, settings.toolPolicies)
    )
      evicts = true;
    if (evicts) await evictUserSessions(userId);
    return settings;
  });
}

/**
 * Apply a column-keyed patch to the global admin settings.
 *
 * @throws {SettingsError} When a value fails validation, or the caller is not
 *   an admin.
 */
export async function applyAdminSettingsPatch(
  actorUserId: string,
  patch: Record<string, unknown>,
): Promise<AdminSettings> {
  if (!(await isAdminUser(actorUserId))) {
    throw new SettingsError("Only an administrator can change global settings.");
  }

  const picked = pickCovered("admin", patch);
  return withRefreshLock("settings:admin", async () => {
    const current = await ensureAdminSettings();
    if (Object.keys(picked).length === 0) return current;

    const candidate = { ...current, ...picked } as AdminSettings;
    const update: Record<string, unknown> = {};
    const working = { ...candidate } as AdminSettings;
    let evictsUser = false;
    let evictsAll = false;

    for (const property of propertiesForColumns("admin", Object.keys(picked))) {
      const leaf = foldProperty(property, candidate, working, update);
      if (property.apply === "none" || !propertyChanged(property, current, leaf)) continue;
      if (property.apply === "allSessions") evictsAll = true;
      else evictsUser = true;
    }

    const settings = await prisma.adminSettings.update({ where: { id: "global" }, data: update });
    if (evictsAll) await evictAllSessions();
    else if (evictsUser) await evictUserSessions(actorUserId);
    return settings;
  });
}

// ─── Provider removal cleanup ──────────────────────────────────────────────

/** What a provider removal clears out of the settings rows. */
export interface ProviderSettingsCleanup {
  provider: string;
  /** Accounts to clean. Omitted cleans every account except `keepUserIds`. */
  userIds?: readonly string[];
  /** Accounts left alone when cleaning every account. */
  keepUserIds?: readonly string[];
  /** Also clear the instance defaults that name the provider. */
  admin?: boolean;
}

/** Whether a stored reference names the provider being removed. */
function referenceNamesProvider(reference: string | null, provider: string): boolean {
  return splitModelReference(reference)?.provider === provider;
}

/** The `AppSettings` column patch a provider removal produces (null: nothing matched). */
function providerSettingsPatch(
  provider: string,
  row: Pick<
    AppSettings,
    | "defaultModelProvider"
    | "defaultModelName"
    | "purposeModelOverrides"
    | "disabledModels"
    | "approvalDecisionModel"
    | "imageModel"
  >,
): Prisma.AppSettingsUncheckedUpdateInput | null {
  const data: Prisma.AppSettingsUncheckedUpdateInput = {};
  let changed = false;

  if (row.defaultModelProvider === provider) {
    data.defaultModelProvider = "";
    data.defaultModelName = "";
    changed = true;
  }

  if (
    row.purposeModelOverrides &&
    typeof row.purposeModelOverrides === "object" &&
    !Array.isArray(row.purposeModelOverrides)
  ) {
    const source = row.purposeModelOverrides as Record<string, unknown>;
    const kept: Record<string, unknown> = {};
    let dropped = false;
    for (const [purpose, entry] of Object.entries(source)) {
      const entryProvider =
        entry && typeof entry === "object" && !Array.isArray(entry)
          ? (entry as { provider?: unknown }).provider
          : undefined;
      if (entryProvider === provider) {
        dropped = true;
        continue;
      }
      kept[purpose] = entry;
    }
    if (dropped) {
      data.purposeModelOverrides =
        Object.keys(kept).length > 0 ? (kept as Prisma.InputJsonValue) : Prisma.DbNull;
      changed = true;
    }
  }

  if (Array.isArray(row.disabledModels)) {
    const stored = row.disabledModels;
    const kept = stored.filter(
      (entry) => !(typeof entry === "string" && referenceNamesProvider(entry, provider)),
    );
    if (kept.length !== stored.length) {
      data.disabledModels = kept as Prisma.InputJsonValue;
      changed = true;
    }
  }

  if (referenceNamesProvider(row.approvalDecisionModel, provider)) {
    data.approvalDecisionModel = null;
    changed = true;
  }

  if (referenceNamesProvider(row.imageModel, provider)) {
    data.imageModel = null;
    changed = true;
  }

  return changed ? data : null;
}

/** The `AdminSettings` column patch a provider removal produces (null: nothing matched). */
function adminProviderSettingsPatch(
  provider: string,
  row: Pick<
    AdminSettings,
    | "globalModelProvider"
    | "globalModelName"
    | "approvalDecisionModel"
    | "imageModel"
    | "globalProviderModels"
  >,
): Prisma.AdminSettingsUncheckedUpdateInput | null {
  const data: Prisma.AdminSettingsUncheckedUpdateInput = {};
  let changed = false;

  if (row.globalModelProvider === provider) {
    data.globalModelProvider = "";
    data.globalModelName = "";
    changed = true;
  }

  if (referenceNamesProvider(row.approvalDecisionModel, provider)) {
    data.approvalDecisionModel = null;
    changed = true;
  }

  if (referenceNamesProvider(row.imageModel, provider)) {
    data.imageModel = null;
    changed = true;
  }

  const switches = row.globalProviderModels;
  if (switches && typeof switches === "object" && !Array.isArray(switches)) {
    const remaining = { ...(switches as Record<string, Prisma.JsonValue>) };
    if (provider in remaining) {
      delete remaining[provider];
      data.globalProviderModels =
        Object.keys(remaining).length > 0 ? (remaining as Prisma.InputJsonValue) : Prisma.DbNull;
      changed = true;
    }
  }

  return changed ? data : null;
}

/**
 * Drop every stored model reference to a provider from the settings rows.
 *
 * Called when a provider is disconnected: a model from it is no longer
 * reachable, so chats, jobs and settings have to fall back to the default
 * instead of naming a model neither the picker nor the runtime has.
 *
 * @returns The accounts whose `AppSettings` row was cleaned.
 */
export async function clearProviderFromSettings(
  options: ProviderSettingsCleanup,
): Promise<string[]> {
  const { provider, userIds, keepUserIds = [], admin = false } = options;
  const where: Prisma.AppSettingsWhereInput = userIds
    ? { userId: { in: [...userIds] } }
    : keepUserIds.length > 0
      ? { userId: { notIn: [...keepUserIds] } }
      : {};

  const rows = await prisma.appSettings.findMany({
    where,
    select: {
      userId: true,
      defaultModelProvider: true,
      defaultModelName: true,
      purposeModelOverrides: true,
      disabledModels: true,
      approvalDecisionModel: true,
      imageModel: true,
    },
  });

  const touched: string[] = [];
  for (const row of rows) {
    const data = providerSettingsPatch(provider, row);
    if (!data) continue;
    await prisma.appSettings.update({ where: { userId: row.userId }, data });
    touched.push(row.userId);
  }

  if (admin) {
    const row = await prisma.adminSettings.findUnique({
      where: { id: "global" },
      select: {
        globalModelProvider: true,
        globalModelName: true,
        approvalDecisionModel: true,
        imageModel: true,
        globalProviderModels: true,
      },
    });
    if (row) {
      const data = adminProviderSettingsPatch(provider, row);
      if (data) {
        await prisma.adminSettings.update({ where: { id: "global" }, data });
      }
    }
  }

  return touched;
}

// ─── Feature access (admin-set, internal column) ─────────────────────────────
//
// `AppSettings.features` is deliberately not a user property: it overrides
// feature gating, so exposing it to `applyUserSettingsPatch` would let a user
// switch on everything an admin turned off. Only the admin routes write it.

/** Persist an account's feature overrides and rebuild its pooled sessions. */
export async function setUserFeatures(userId: string, features: FeatureOverrides): Promise<void> {
  const wanted = normalizeFeatureOverrides(features);
  await withRefreshLock(`settings:user:${userId}`, async () => {
    const current = await prisma.appSettings.findUnique({
      where: { userId },
      select: { features: true },
    });
    if (JSON.stringify(normalizeFeatureOverrides(current?.features)) === JSON.stringify(wanted)) {
      return;
    }

    const value = Object.keys(wanted).length ? (wanted as Prisma.InputJsonValue) : Prisma.DbNull;
    await prisma.appSettings.upsert({
      where: { userId },
      create: { id: newId(), userId, features: value },
      update: { features: value },
    });

    // Feature gating decides which tools a pooled session gets, so the account's
    // sessions have to be rebuilt for the change to reach the next turn.
    await evictUserSessions(userId);
  });
}
