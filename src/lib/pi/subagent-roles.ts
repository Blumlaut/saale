/**
 * The roles a subagent can run as.
 *
 * A role decides what the child may touch and how its shell is judged. The
 * task the parent writes is the child's prompt, so a role carries one line
 * saying who it is and no scripted instructions.
 *
 * A child never gets the `subagent` category, so a chain stops at one level.
 */

import { CODER_TOOL_DEFAULTS } from "./coder-tools";
import { TOOL_CATEGORIES, type ToolCategoryKey } from "./tool-categories";
import type { ToolPolicy } from "./tool-infos";

export const SUBAGENT_ROLE_IDS = ["scout", "worker"] as const;

export type SubagentRoleId = (typeof SUBAGENT_ROLE_IDS)[number];

/** How many subagent levels a chat may open. One: a child cannot start a child. */
export const MAX_SUBAGENT_DEPTH = 1;

export interface SubagentRole {
  id: SubagentRoleId;
  label: string;
  description: string;
  /** What the child's system prompt adds, after the coder prompt. */
  identity: string;
  /** Tool categories the child runs with. */
  toolConfig: Record<ToolCategoryKey, boolean>;
  /**
   * The role's own policies, and the whole of them. What a coder chat gives its
   * agent stays with the parent, so a scout is never handed the file writers.
   * `off` leaves a tool out of the set, and nothing reopens one.
   */
  toolPolicies: Record<string, ToolPolicy>;
  /** Judge shell commands by what they do, so a child that may not write only reads. */
  readOnlyShell: boolean;
}

/** Reading, searching and the web. No tool that writes a file or another chat. */
const READ_ONLY_CATEGORIES: readonly ToolCategoryKey[] = ["terminal", "web"];

/** A triage scout's set: the checkout's read tools, without the web. */
export const READ_ONLY_CHECKOUT_TOOL_CONFIG: Record<ToolCategoryKey, boolean> = categoriesOn([
  "terminal",
]);

/** Every category on or off, from the ones a role works with. */
function categoriesOn(enabled: readonly ToolCategoryKey[]): Record<ToolCategoryKey, boolean> {
  return Object.fromEntries(
    TOOL_CATEGORIES.map((category) => [category.key, enabled.includes(category.key)]),
  ) as Record<ToolCategoryKey, boolean>;
}

const ROLES: Record<SubagentRoleId, SubagentRole> = {
  scout: {
    id: "scout",
    label: "Scout",
    description: "Read the code and report what it finds. It cannot change anything.",
    identity:
      "You are a scout. Read the checkout, find what the task needs and report it. " +
      "The chat that asked you does the changing.",
    toolConfig: categoriesOn(READ_ONLY_CATEGORIES),
    toolPolicies: { write: "off", edit: "off" },
    readOnlyShell: true,
  },
  worker: {
    id: "worker",
    label: "Worker",
    description: "Do the task in the checkout, editing files and running commands.",
    identity:
      "You are a worker. Do the task in the checkout and report what you changed. " +
      "Ask before anything the task does not cover.",
    toolConfig: { ...CODER_TOOL_DEFAULTS, subagent: false },
    // A child is handed its role's policies, so the writer states its own.
    toolPolicies: { write: "allow", edit: "allow" },
    readOnlyShell: false,
  },
};

export function isSubagentRoleId(value: unknown): value is SubagentRoleId {
  return typeof value === "string" && (SUBAGENT_ROLE_IDS as readonly string[]).includes(value);
}

/** The role a chat was started as, or null for a chat the user started. */
export function resolveSubagentRole(agentRole: string | null | undefined): SubagentRole | null {
  return isSubagentRoleId(agentRole) ? ROLES[agentRole] : null;
}

/**
 * The tool categories a child runs with: the role's set, with whatever the user
 * switched in the child's own settings on top. A chain never opens.
 */
export function resolveSubagentToolConfig(
  role: SubagentRole,
  stored: Record<string, unknown> | null | undefined,
): Record<ToolCategoryKey, boolean> {
  const config = { ...role.toolConfig };
  for (const category of TOOL_CATEGORIES) {
    const entry = stored?.[category.key];
    if (typeof entry === "boolean") config[category.key] = entry;
  }
  // No role opens a chain, whatever a stored config says.
  config.subagent = false;
  return config;
}

/** A child's policies: the role's own, with the user's choices in the child chat on top. */
export function resolveSubagentToolPolicies(
  role: SubagentRole,
  stored: Record<string, string> | null | undefined,
): Record<string, string> {
  const policies = { ...role.toolPolicies, ...stored };
  // What a role switches off is what it promised the user, so a stored "allow"
  // never brings it back. Anything else the chat asks for still wins.
  for (const [tool, policy] of Object.entries(role.toolPolicies)) {
    if (policy === "off") policies[tool] = "off";
  }
  return policies;
}
