import {
  type ModelRuntime,
  type ToolDefinition,
  type ToolLoadout,
} from "@earendil-works/pi-coding-agent";
import type { ToolConfig, ToolCategoryKey, ToolExposureConfig } from "./tool-categories";
import { DEFAULT_TOOL_EXPOSURE, TOOL_CATEGORIES } from "./tool-categories";
import { findToolInfo } from "./tool-infos";
import { resolveToolPolicy } from "./tool-policy";
import { canExec as canRunCommands } from "@/lib/sandbox/client";
import { loadUserFeatures } from "@/lib/permissions/feature-access";
import type { SessionBuildContext } from "@/lib/session-context";
import { featureForToolCategory } from "@/lib/permissions/features";
import { withAbortSignal } from "./tool-abort";
import { resolveImageCapabilities } from "./image-model";
import { createChatTools, createShowFileTool } from "./tools/chat-tools";
import { createParentChatTool } from "./tools/parent-chat-tools";
import { createMailTools } from "./tools/mail-tools";
import { createImageTools } from "./tools/image-tools";
import { DEFAULT_IMAGE_SIZES } from "@/lib/providers/images/sizes";
import { createContactTools } from "./tools/contact-tools";
import { createJobTools } from "./tools/job-tools";
import { createCalendarTools } from "./tools/calendar-tools";
import { createWebTools } from "./tools/web-tools";
import { createMemoryTools } from "./tools/memory-tools";
import { createTaskTools } from "./tools/task-tools";
import { createAutomationTools } from "./tools/automation-tools";
import { createTelegramTools } from "./tools/telegram-tools";
import { createInfraTools } from "./tools/infra-tools";
import { createSettingsTools } from "@/lib/settings/tools";
import { createProjectTools } from "@/lib/coder/tools";
import {
  createSubagentReadTool,
  createSubagentSendTool,
  createSubagentTools,
} from "./tools/subagent-tools";

// ─── Tool Factory Registry ───────────────────────────────────────────────────

/**
 * What a factory may need beyond its user and session.
 *
 * Only the categories with a model behind them read it: an image model that
 * takes no reference picture leaves `edit` false, and the edit tool is never
 * built.
 */
interface ToolBuildContext {
  /** Whether the account's image model takes a picture to edit. */
  editImages: boolean;
  /** The sizes the account renders at, the first one being the default. */
  imageSizes: string[];
  /** The frames a hosted image model draws in; empty for a diffusion server. */
  imageAspectRatios: string[];
}

/**
 * Factory function that creates tools for a given category.
 *
 * `sessionId` is the session the tools are being resolved for. most
 * categories ignore it, but a tool that acts on chats needs to know which
 * chat it belongs to (a chat must not respond to itself).
 */
type ToolFactory = (
  userId: string,
  sessionId: string,
  context: ToolBuildContext,
) => ToolDefinition[] | ToolDefinition;

/** Every tool available, for the catalog and the tools that only need names. */
const EVERYTHING: ToolBuildContext = {
  editImages: true,
  imageSizes: [...DEFAULT_IMAGE_SIZES],
  imageAspectRatios: [],
};

/**
 * Registry mapping tool category keys to their factory functions.
 * For categories with built-in Pi tools (bash, files), the factory is inline.
 * For custom categories, it delegates to the dedicated tool module.
 */
const TOOL_FACTORIES: Record<ToolCategoryKey, ToolFactory> = {
  terminal: (_userId) => {
    // Terminal tools are created inline in resolveTools()
    return [];
  },
  email: (userId) => createMailTools(userId),
  contacts: (userId) => createContactTools(userId),
  jobs: (userId) => createJobTools(userId),
  calendar: (userId) => createCalendarTools(userId),
  chatSearch: (userId, sessionId) => createChatTools(userId, sessionId),
  telegram: (userId, sessionId) => createTelegramTools(userId, sessionId),
  web: () => createWebTools(),
  image: (userId, sessionId, context) =>
    createImageTools(userId, sessionId, {
      edit: context.editImages,
      sizes: context.imageSizes,
      aspectRatios: context.imageAspectRatios,
    }),
  memory: (userId) => createMemoryTools(userId),
  tasks: (userId) => createTaskTools(userId),
  watchers: (userId, sessionId) => createAutomationTools(userId, sessionId),
  infra: (userId) => createInfraTools(userId),
  coder: (userId, sessionId) => createProjectTools(userId, sessionId),
  subagent: (userId, sessionId) => [
    createSubagentTools(userId, sessionId),
    createSubagentSendTool(userId, sessionId),
    createSubagentReadTool(userId, sessionId),
  ],
  settings: (userId, sessionId) => createSettingsTools(userId, sessionId),
  // MCP tools are registered by Pi's MCP extension when the session starts.
  mcp: () => [],
};

// ─── Tool Resolution ─────────────────────────────────────────────────────────

/**
 * Metadata for a single tool (name + description + label).
 * Used by the settings UI to render per-tool policy selectors.
 */
export interface ToolInfo {
  name: string;
  label: string;
  description: string;
}

/**
 * Every tool this app defines, built for a user.
 *
 * The settings UI reads names and descriptions off it, and the result-shape
 * test walks it to check what each tool promises a programmatic caller. Both
 * only build definitions. a tool touches the database when it runs, not when
 * it is created.
 */
export function getAllToolDefinitions(userId: string, sessionId: string): ToolDefinition[] {
  const definitions: ToolDefinition[] = [];

  for (const category of TOOL_CATEGORIES) {
    if (category.key === "terminal") continue;
    const factory = TOOL_FACTORIES[category.key];
    if (!factory) continue;

    const result = factory(userId, sessionId, EVERYTHING) as ToolDefinition[] | ToolDefinition;
    definitions.push(...(Array.isArray(result) ? result : [result]));
  }

  return definitions;
}

/**
 * Get all available tool names and descriptions.
 * Used by the settings UI to render per-tool policy selectors.
 * Does not require a userId. returns the static catalog of all tools.
 */
export function getAllToolInfos(): ToolInfo[] {
  // Terminal tools (built-in Pi tools)
  const terminalTools: ToolInfo[] = [
    { name: "read", label: "Read", description: "Read file contents" },
    { name: "write", label: "Write", description: "Write content to a file" },
    { name: "edit", label: "Edit", description: "Edit a file with targeted replacements" },
    { name: "bash", label: "Bash", description: "Execute shell commands" },
  ];

  // Collect from all factories (using dummy ids. we only need names/descriptions)
  const allTools: ToolInfo[] = [...terminalTools];

  for (const tool of getAllToolDefinitions("dummy", "dummy")) {
    allTools.push({ name: tool.name, label: tool.label, description: tool.description });
  }

  return allTools;
}

/**
 * Resolve the full set of active tools from a ToolConfig.
 *
 * Backward compat: existing sessions may have { files: true } or { bash: true }.
 * These are mapped to { terminal: true } for resolution.
 *
 * @param options.exposure - Per-category exposure (`AppSettings.toolExposure`).
 *   Categories left at their default are resolved from `TOOL_CATEGORIES`;
 *   `codemode`/`deferred` tools are registered but not declared to the model,
 *   and codemode scripts reach them through the tool registry.
 * @param options.toolPolicies - Per-tool approval policies (`AppSettings.toolPolicies`).
 *   A tool set to `off` is left out entirely.
 */
export async function resolveTools(
  userId: string,
  sessionId: string,
  config: Required<ToolConfig>,
  options: {
    createSandboxScopedTools: (
      userId: string,
      sessionId: string,
      ctx?: SessionBuildContext,
    ) => Promise<{
      read: ToolDefinition;
      write: ToolDefinition;
      edit: ToolDefinition;
      bash: ToolDefinition;
    }>;
    /** How each category's tools reach the model. */
    exposure?: ToolExposureConfig | null | undefined;
    /** Per-tool approval policies (`AppSettings.toolPolicies`). */
    toolPolicies?: Record<string, string> | null | undefined;
    /**
     * The runtime the caller already built, so resolving what the image model
     * can do costs no second build. A caller without one gets it built only
     * when an image model is picked.
     */
    modelRuntime?: ModelRuntime;
    /** One build's shared row reads, when the caller is building a session. */
    sessionContext?: SessionBuildContext | undefined;
    /** The parent of a side chat, so it can peek at the chat that started it. */
    sideChatParentId?: string | null | undefined;
  },
): Promise<ToolDefinition[]> {
  const tools: ToolDefinition[] = [];

  // Feature gating: an account without a feature must not get its tools, even if
  // the user's tool config still says "enabled".
  const features = await loadUserFeatures(userId, options.sessionContext);

  // Image generation needs a model to call: nobody picked one, or Pi has no such
  // model for this account, means no tool to offer.
  const imageCapabilities = await resolveImageCapabilities(
    userId,
    options.modelRuntime,
    options.sessionContext,
  );
  const buildContext: ToolBuildContext = {
    editImages: imageCapabilities.edit,
    imageSizes: imageCapabilities.sizes,
    imageAspectRatios: imageCapabilities.aspectRatios,
  };

  // Backward compat: map legacy keys to terminal
  const terminalEnabled =
    (config.terminal ||
      (config as Record<string, boolean>).files ||
      (config as Record<string, boolean>).bash) &&
    features.terminal;

  // ── Terminal tools (shell + file ops via open-terminal) ───────────────
  if (terminalEnabled && canRunCommands()) {
    const sandboxTools = await options.createSandboxScopedTools(
      userId,
      sessionId,
      options.sessionContext,
    );
    tools.push(sandboxTools.read, sandboxTools.write, sandboxTools.edit, sandboxTools.bash);
    tools.push(createShowFileTool(userId, sessionId));
  } else if (terminalEnabled) {
    console.warn("Terminal enabled but commands cannot run here. Terminal tools unavailable.");
  }

  // ── Custom tools (dispatched via registry) ────────────────────────────
  for (const category of TOOL_CATEGORIES) {
    // Skip terminal. handled above
    if (category.key === "terminal") continue;

    // Every category belongs to a feature; a category with no owner is a
    // registry mistake, so it stays ungated.
    const feature = featureForToolCategory(category.key);
    if (feature && !features[feature]) continue;

    if (category.key === "image" && !imageCapabilities.generate) continue;

    if (config[category.key]) {
      const factory = TOOL_FACTORIES[category.key];
      if (factory) {
        const result = factory(userId, sessionId, buildContext);
        if (Array.isArray(result)) {
          tools.push(...result);
        } else {
          tools.push(result);
        }
      }
    }
  }

  // ── Drop the tools the user set to "off" ────────────────────────────
  // The approval gate refuses the call anyway, so declaring the tool only
  // spends schema tokens and invites a call that cannot run. Tools registered
  // after the session (plugin, MCP) are not built here, and the gate stays the
  // one that blocks those.
  const permitted = tools.filter(
    (tool) => resolveToolPolicy(tool.name, { toolPolicies: options.toolPolicies }) !== "off",
  );

  // ── Put categories behind codemode ──────────────────────────────────
  // Exposure is how Pi decides whether a tool is declared to the model or only
  // reachable from a codemode script; the gate and abort wrappers below both
  // spread the definition, so it survives them. Categories the user left alone
  // keep their registry default.
  // A side chat reads its parent on demand, through the same exposure pass
  // as every other tool.
  const withPeek = options.sideChatParentId
    ? [...permitted, createParentChatTool(userId, options.sideChatParentId)]
    : permitted;
  const exposed = applyToolExposure(withPeek, options.exposure ?? {});

  // ── Make every tool call cancellable ────────────────────────────────
  // Pi awaits tool execution and only checks the abort signal between tool
  // calls, so a Stop that arrives during a tool would otherwise not take effect
  // until that tool finishes. Applied here so every resolved tool has it.

  // ── Answer the model's call of a tool this chat does not have ───────
  // The tools dropped above are gone from the list, so the model calling one
  // gets Pi's bare "Tool not found". One shared answer covers every left-out
  // tool, attached after the wrappers so their spreads keep it.
  const directCallError = createDirectCallError(options.toolPolicies);
  return exposed.map((tool) => ({ ...withAbortSignal(tool), directCallError }));
}

/**
 * What the model reads when it calls a Saale tool this chat does not have.
 *
 * Pi asks the active tools for that text, the first answer winning, so one
 * definition answers for every tool `resolveTools()` left out. Names outside
 * the catalog (an MCP server's, a plugin's) stay unanswered, keeping Pi's own
 * wording.
 */
function createDirectCallError(
  toolPolicies: Record<string, string> | null | undefined,
): (toolName: string, loadout: ToolLoadout) => string | undefined {
  return (toolName, loadout) => {
    // A tool activated earlier in the turn is declared already, so the next
    // turn has it.
    if (loadout.declared.some((tool) => tool.name === toolName)) return undefined;
    // Pi's codemode tool answers for the tools scripts reach.
    if (loadout.registered.some((tool) => tool.name === toolName)) return undefined;
    if (loadout.callable.some((tool) => tool.name === toolName)) return undefined;
    if (!findToolInfo(toolName)) return undefined;

    if (resolveToolPolicy(toolName, { toolPolicies }) === "off") {
      return `Tool ${toolName} is switched off for this chat: the user set it to Off in their tool settings.`;
    }
    return `Tool ${toolName} is not enabled for this chat.`;
  };
}

/**
 * Set each tool's Pi exposure: the user's setting for its category when they
 * made one, otherwise the tool's own default from the shared catalog, otherwise
 * the category's default.
 *
 * The catalog decides rather than the loop that produced the tool, because a
 * category's tools are not always built together: `show_file` ships with the
 * terminal bundle but belongs to "Chat history". Tools missing from the catalog
 * stay `direct`.
 *
 * The middle step is what splits a `codemode` category in two: its read-only
 * tools are listed in codemode's catalog and the rest are `deferred`. callable
 * from a script, but found with `searchTools` rather than advertised. See
 * `ToolInfo.defaultExposure`.
 */
function applyToolExposure(
  tools: ToolDefinition[],
  exposure: ToolExposureConfig,
): ToolDefinition[] {
  return tools.map((tool) => {
    const info = findToolInfo(tool.name);
    if (!info?.category) return tool;
    const level =
      exposure[info.category] ?? info.defaultExposure ?? DEFAULT_TOOL_EXPOSURE[info.category];
    if (!level || level === "direct") return tool;
    return { ...tool, exposure: level };
  });
}
