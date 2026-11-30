/**
 * What an account's features leave of the tool registry.
 *
 * A category belongs to a feature (see `features.ts`), and an account without
 * that feature has no business seeing the category: no tools, no switch in the
 * settings, and no line in the prompt telling the model it exists. Everything
 * that offers a category asks here first, so one admin switch closes all three.
 *
 * Client-safe: the settings screens filter their rows with the same answer the
 * registry gates tools with.
 */

import {
  TOOL_CATEGORIES,
  type ToolCategory,
  type ToolCategoryKey,
  type ToolConfig,
} from "@/lib/pi/tool-categories";
import { featureForToolCategory, type FeatureMap } from "./features";

/** Whether the account's features leave a tool category available. */
export function isCategoryAvailable(
  category: ToolCategoryKey | string,
  features: FeatureMap,
): boolean {
  const feature = featureForToolCategory(category);
  // A category with no owner is a registry mistake, so it stays ungated.
  return !feature || features[feature];
}

/** The categories the account may use, in registry order. */
export function availableToolCategories(features: FeatureMap): ToolCategory[] {
  return TOOL_CATEGORIES.filter((category) => isCategoryAvailable(category.key, features));
}

/** A tool config with every category the account lost switched off. */
export function gateToolConfig(config: ToolConfig, features: FeatureMap): ToolConfig {
  const out: ToolConfig = { ...config };
  for (const category of TOOL_CATEGORIES) {
    if (!isCategoryAvailable(category.key, features)) out[category.key] = false;
  }
  return out;
}
