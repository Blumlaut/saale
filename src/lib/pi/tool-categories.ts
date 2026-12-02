/**
 * Tool category metadata. single source of truth.
 *
 * Every tool category is declared here with its display metadata.
 * - `ToolConfig` type is derived from this array
 * - `DEFAULT_TOOL_CONFIG` is derived from this array
 * - UI components (settings, input bar) derive labels from this array
 * - `tool-registry.ts` maps categories to their tool factories
 *
 * Add a new category here and everything else picks it up automatically.
 */

import type { LucideIcon } from "lucide-react";
import {
  Terminal,
  Mail,
  ListTodo,
  Calendar,
  History,
  Globe,
  Brain,
  CheckSquare,
  Radar,
  Server,
  SlidersHorizontal,
  Send,
  Users,
  FolderGit2,
  Plug,
  Image,
  Bot,
} from "lucide-react";

export interface ToolCategory {
  /** Unique key. matches ToolConfig property name */
  key: string;
  /** Display name shown in UI toggles */
  label: string;
  /** One-line description shown in settings */
  description: string;
  /** Icon shown in tool category selectors */
  icon: LucideIcon;
  /** Enabled by default for new users */
  defaultEnabled: boolean;
  /** How the category's tools reach the model unless the user changes it. */
  defaultExposure: ToolExposure;
}

/**
 * Registry of all tool categories.
 * Source of truth. types, defaults, and UI all derive from here.
 */
export const TOOL_CATEGORIES: ToolCategory[] = [
  {
    key: "terminal",
    label: "Terminal",
    description: "Run commands and manage files in a sandboxed workspace",
    icon: Terminal,
    defaultEnabled: true,
    // The core working tools: always declared, the model must reach for them
    // without a discovery step.
    defaultExposure: "direct",
  },
  {
    key: "email",
    label: "Email",
    description: "Access and manage email accounts",
    icon: Mail,
    defaultEnabled: true,
    defaultExposure: "codemode",
  },
  {
    key: "contacts",
    label: "Contacts",
    description: "Look up and manage the user's contact book",
    icon: Users,
    defaultEnabled: true,
    defaultExposure: "codemode",
  },
  {
    key: "jobs",
    label: "Jobs",
    description: "Manage scheduled background jobs",
    icon: ListTodo,
    defaultEnabled: true,
    defaultExposure: "codemode",
  },
  {
    key: "calendar",
    label: "Calendar",
    description: "Access and manage calendar events",
    icon: Calendar,
    defaultEnabled: true,
    defaultExposure: "codemode",
  },
  {
    key: "chatSearch",
    label: "Chat history",
    description: "Search, respond in, and delete conversations",
    icon: History,
    defaultEnabled: true,
    defaultExposure: "codemode",
  },
  {
    key: "telegram",
    label: "Telegram",
    description: "Message the user on Telegram between conversations",
    icon: Send,
    defaultEnabled: true,
    // Reaching the user is the point of the tool, so the model must know it can
    // do it without spending a discovery step first.
    defaultExposure: "direct",
  },
  {
    key: "web",
    label: "Web",
    description: "Search and fetch web content",
    icon: Globe,
    defaultEnabled: true,
    defaultExposure: "direct",
  },
  {
    key: "image",
    label: "Images",
    description: "Render images with the account's image model",
    icon: Image,
    defaultEnabled: true,
    // Rendering is a deliberate act with a real cost, so the model has to know
    // the tool exists without a discovery step it would never think to take.
    defaultExposure: "direct",
  },
  {
    key: "memory",
    label: "Memory",
    description: "Search and manage persistent AI memories",
    icon: Brain,
    defaultEnabled: true,
    defaultExposure: "direct",
  },
  {
    key: "tasks",
    label: "Tasks",
    description: "Create and manage tasks and to-dos",
    icon: CheckSquare,
    defaultEnabled: true,
    defaultExposure: "codemode",
  },
  {
    key: "watchers",
    label: "Automations",
    description: "Scheduled work that wakes the agent when its condition matches",
    icon: Radar,
    defaultEnabled: true,
    defaultExposure: "codemode",
  },
  {
    key: "infra",
    label: "Infrastructure",
    description: "Manage remote machines via SSH",
    icon: Server,
    defaultEnabled: true,
    defaultExposure: "codemode",
  },
  {
    key: "coder",
    label: "Projects",
    description: "List the user's projects and hand work to a project chat",
    icon: FolderGit2,
    defaultEnabled: true,
    defaultExposure: "codemode",
  },
  {
    key: "subagent",
    label: "Subagents",
    description: "Hand a task to a child chat that works on its own and reports back",
    icon: Bot,
    // Off in a conversation: spending a second model on every "why" is not what
    // a chat is for. A coder chat starts with it on (see `coder-tools.ts`).
    defaultEnabled: false,
    // Delegating is deliberate, so the model has to know the tool exists without
    // a discovery step it would never think to take.
    defaultExposure: "direct",
  },
  {
    key: "mcp",
    label: "MCP servers",
    description: "Tools from the MCP servers you connect under Integrations",
    icon: Plug,
    defaultEnabled: true,
    // A server can bring hundreds of tools, so its tools start behind codemode.
    defaultExposure: "codemode",
  },
  {
    key: "settings",
    label: "Settings",
    description: "Read and change Saale settings and preferences",
    icon: SlidersHorizontal,
    defaultEnabled: true,
    // Changing a setting is an occasional, deliberate act rather than part of
    // everyday work, so the two tools sit in codemode's catalog instead of
    // being declared on every request.
    defaultExposure: "codemode",
  },
];

/**
 * Derive the ToolConfig type from the category registry.
 * This ensures the config type is always in sync with the categories.
 */
export type ToolCategoryKey = (typeof TOOL_CATEGORIES)[number]["key"];
export type ToolConfig = Partial<Record<ToolCategoryKey, boolean>>;

/**
 * Derive the default tool config from the category registry.
 */
export const DEFAULT_TOOL_CONFIG: Record<ToolCategoryKey, boolean> = Object.fromEntries(
  TOOL_CATEGORIES.map((c) => [c.key, c.defaultEnabled]),
) as Record<ToolCategoryKey, boolean>;

/**
 * How a category's tools reach the model.
 *
 * - `direct`. declared to the model and callable by name. Costs context on
 *   every request, whether or not the tools are used.
 * - `codemode`. not declared; listed in the `codemode` tool's catalog and
 *   callable from a script. Costs context only through that catalog (bounded
 *   by codemode's inline budget) and the approval gate still applies.
 * - `deferred`. not declared and not listed; codemode scripts find it with
 *   `searchTools()`. Costs no context until the model looks for it.
 */
export type ToolExposure = "direct" | "codemode" | "deferred";

/** Per-category exposure. Sparse. an absent key means the category default. */
export type ToolExposureConfig = Partial<Record<ToolCategoryKey, ToolExposure>>;

/**
 * Exposure used for a category the user has not changed.
 *
 * Saale hides the niche tool sets behind codemode by default: a chat that only
 * needs memory and the web should not pay for the email, jobs, calendar and
 * infra catalogs on every request. The three `direct` categories are the ones
 * an ordinary conversation reaches for most. flipping them to codemode would
 * make the common case slower (a script per lookup) to save context it uses.
 */
export const DEFAULT_TOOL_EXPOSURE: Record<ToolCategoryKey, ToolExposure> = Object.fromEntries(
  TOOL_CATEGORIES.map((c) => [c.key, c.defaultExposure]),
) as Record<ToolCategoryKey, ToolExposure>;

/** The exposure a category resolves to: the user's choice, else its registry default. */
export function resolveCategoryExposure(
  exposure: ToolExposureConfig | null | undefined,
  key: ToolCategoryKey,
): ToolExposure {
  return exposure?.[key] ?? DEFAULT_TOOL_EXPOSURE[key] ?? "direct";
}

/**
 * How many tokens of the codemode catalog the model is given.
 *
 * Pi's default is 3000, and it fills cheapest-first by cost, so a catalog left
 * to grow spends the budget on whichever tools happened to be worded shortest
 * and drops the longest ones. which were the entry points (`mail_search`,
 * `watcher_list`). One list tool per area is listed now (see
 * `ToolInfo.defaultExposure`) and costs about 2400 tokens; the rest of the
 * budget is headroom for the tools an MCP server connects with, which a script
 * finds with `searchTools` when they do not fit.
 * `tool-catalog-drift.test.ts` fails if a newly listed tool no longer fits.
 */
export const CODEMODE_INLINE_BUDGET = 4000;

/** Display metadata for the exposure selector, in preference order. */ export const TOOL_EXPOSURES: Array<{
  value: ToolExposure;
  label: string;
  description: string;
}> = [
  {
    value: "direct",
    label: "Always available",
    description: "The model sees these tools on every request.",
  },
  {
    value: "codemode",
    label: "Via codemode",
    description: "Hidden from the model; reachable by writing a script that calls them.",
  },
  {
    value: "deferred",
    label: "Search only",
    description: "Hidden entirely; found by searching from a codemode script.",
  },
];

/**
 * Whether any enabled category reaches the model through codemode.
 *
 * What decides whether the session's prompt describes codemode at all: a chat
 * that declares every tool it has pays for that explanation, and the model would
 * be told to search for tools that are already in front of it.
 */
export function hasCodemodeCategory(
  config: Record<string, boolean | undefined> | null | undefined,
  exposure: ToolExposureConfig | null | undefined = null,
): boolean {
  return TOOL_CATEGORIES.some((category) => {
    if (!isCategoryEnabled(config, category.key)) return false;
    const chosen = exposure?.[category.key] ?? category.defaultExposure;
    return chosen !== "direct";
  });
}

/** Whether a value is a known exposure. */
export function isToolExposure(value: unknown): value is ToolExposure {
  return value === "direct" || value === "codemode" || value === "deferred";
}

/**
 * Look up a category by key.
 */
export function getToolCategory(key: string): ToolCategory | undefined {
  return TOOL_CATEGORIES.find((c) => c.key === key);
}

/** The entries of a stored config that name a category with a boolean. */
export function toolCategoryEntries(value: unknown): Array<[ToolCategoryKey, boolean]> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const stored = value as Record<string, unknown>;
  const entries: Array<[ToolCategoryKey, boolean]> = [];
  for (const category of TOOL_CATEGORIES) {
    const entry = stored[category.key];
    if (typeof entry === "boolean") entries.push([category.key, entry]);
  }
  return entries;
}

/**
 * Whether a category is enabled for a stored config that may not name it.
 *
 * A stored config is sparse and can predate a category, so an absent key means
 * the category sits at its registry default. not that it is off. Reading
 * `config[key]` directly would switch every newly added category off for users
 * whose settings were saved earlier.
 */
export function isCategoryEnabled(
  config: Record<string, boolean | undefined> | null | undefined,
  key: string,
): boolean {
  return config?.[key] ?? getToolCategory(key)?.defaultEnabled ?? false;
}
