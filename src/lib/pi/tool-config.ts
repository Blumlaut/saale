/**
 * The one place a chat's tool categories are resolved.
 *
 * Stored configs are sparse: only categories the user switched away from the
 * defaults are kept. A chat's own switches sit over its project's switches,
 * which sit over the account's "Projects" defaults, which sit over the coder
 * defaults. A plain chat sits over the account's chat defaults.
 */

import {
  DEFAULT_TOOL_CONFIG,
  TOOL_CATEGORIES,
  type ToolCategoryKey,
  type ToolConfig,
} from "./tool-categories";
import { CODER_TOOL_DEFAULTS } from "./coder-tools";

export { DEFAULT_TOOL_CONFIG } from "./tool-categories";
export type { ToolConfig } from "./tool-categories";

/** Explicit category switches, kept to the categories that exist. */
export type ToolConfigLayer = Partial<Record<ToolCategoryKey, boolean>>;

/** A stored config kept to known categories that hold a boolean. */
export function sparseToolConfig(value: unknown): ToolConfigLayer {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const stored = value as Record<string, unknown>;
  const result: ToolConfigLayer = {};
  for (const category of TOOL_CATEGORIES) {
    const entry = stored[category.key];
    if (typeof entry === "boolean") result[category.key] = entry;
  }
  return result;
}

/**
 * Merge sparse layers over a default set. Earlier layers win, and a category
 * no layer names keeps its default.
 */
export function layerToolConfig(
  defaults: Record<ToolCategoryKey, boolean>,
  layers: readonly unknown[],
): Required<ToolConfig> {
  const config = { ...defaults } as Required<ToolConfig>;
  for (const category of TOOL_CATEGORIES) {
    for (const layer of layers) {
      if (!layer || typeof layer !== "object" || Array.isArray(layer)) continue;
      const entry = (layer as Record<string, unknown>)[category.key];
      if (typeof entry === "boolean") {
        config[category.key] = entry;
        break;
      }
    }
  }
  return config;
}

/** A plain chat: its own switches, the account's chat defaults, registry defaults. */
export function resolveChatToolConfig(
  chat: unknown,
  accountDefault?: unknown,
): Required<ToolConfig> {
  return layerToolConfig(DEFAULT_TOOL_CONFIG, [chat, accountDefault]);
}

/** A project chat: its own switches, then project, account project defaults, coder defaults. */
export function resolveProjectChatToolConfig(
  chat: unknown,
  project: unknown,
  accountDefault?: unknown,
): Required<ToolConfig> {
  return layerToolConfig(CODER_TOOL_DEFAULTS, [chat, project, accountDefault]);
}

/** A project's settings: its switches, the account's project defaults, coder defaults. */
export function resolveProjectToolConfig(
  project: unknown,
  accountDefault?: unknown,
): Required<ToolConfig> {
  return layerToolConfig(CODER_TOOL_DEFAULTS, [project, accountDefault]);
}
