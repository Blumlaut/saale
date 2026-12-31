import type { AgentSession, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { prisma } from "@/lib/db";
import { getSessionDir } from "./agent-pool";
import { resolveApprovalDecisionModel, type DecisionModelRef } from "./decision-model";
import { resolveChatModel } from "./model-resolution";
import { createPersistentSession } from "./persistent-session";
import { buildAgentSystemPrompt } from "./processing-state";
import { buildCoderSystemPrompt } from "./coder-prompt";
import { sessionEnvValues } from "./session-env";
import { commitAttributionLine, resolveAttributionLine } from "./commit-attribution";
import { resolveCoderToolPolicies } from "./coder-tools";
import { loadUserFeatures } from "@/lib/permissions/feature-access";
import { gateToolConfig } from "@/lib/permissions/tool-gating";
import { createSessionBuildContext, type SessionBuildContext } from "@/lib/session-context";
import {
  resolveSubagentRole,
  resolveSubagentToolConfig,
  resolveSubagentToolPolicies,
} from "./subagent-roles";
import { listSandboxEnvNames } from "@/lib/sandbox/env";
import { previewConfig } from "@/lib/preview/config";
import type { ApprovalRequest } from "./tool-approval-gate";
import { hasCodemodeCategory, type ToolConfig, type ToolExposureConfig } from "./tool-categories";
import { normalizeToolExposure } from "./tool-exposure";
import { loadUserMcpServers } from "@/lib/mcp/servers";
import type { ChatMode } from "@/lib/coder/checkout";
import { promptSearchSources } from "@/lib/web/prompt";
import { readStoredGithubSource } from "@/lib/github";
import { isBuiltinSkillName, VISUALS_SKILL } from "@/lib/skills/builtin";
import { loadProjectChatDefaults } from "@/lib/coder/project-tools";
import { loadChatToolConfigState } from "@/lib/chat/tool-config";
import { SIDE_CHAT_ORIGIN, TRIAGE_CHAT_ORIGIN } from "@/lib/chat/origins";

/**
 * The single place a chat session's Pi agent is created.
 *
 * Every entry point that can bring a chat's agent into the pool must build it
 * identically. most importantly the approval channel, which the session's gate
 * publishes through and which is fixed at creation.
 */

/** AppSettings fields a chat agent session is built from. */
export interface ChatUserSettings {
  /** Custom instructions appended to the Saale system prompt. */
  customInstructions: string | null;
  /** Custom instructions for a coder chat, in place of `customInstructions`. */
  coderCustomInstructions: string | null;
  /** Per-tool approval policies, keyed by tool name. */
  toolPolicies: Record<string, string> | null;
  /** Per-category exposure. how each category's tools reach the model. */
  toolExposure: ToolExposureConfig | null;
  /** The decision model that judges what `auto` would run on its own. */
  approvalDecisionModel: DecisionModelRef | null;
}

/** Load the user settings that shape a chat agent session. */
export async function loadChatUserSettings(
  userId: string,
  ctx?: SessionBuildContext,
): Promise<ChatUserSettings> {
  const settings = ctx
    ? await ctx.appSettings()
    : await prisma.appSettings.findUnique({
        where: { userId },
        select: {
          agentCustomInstructions: true,
          coderCustomInstructions: true,
          toolPolicies: true,
          toolExposure: true,
          approvalDecisionModel: true,
        },
      });
  return {
    customInstructions: settings?.agentCustomInstructions ?? null,
    coderCustomInstructions: settings?.coderCustomInstructions ?? null,
    toolPolicies: (settings?.toolPolicies as Record<string, string> | null) ?? null,
    toolExposure: normalizeToolExposure(settings?.toolExposure),
    approvalDecisionModel: await resolveApprovalDecisionModel(settings?.approvalDecisionModel, ctx),
  };
}

/** The configuration a chat agent session is built from (ChatSession row). */
export interface ChatSessionModelConfig {
  modelProvider: string | null;
  modelName: string | null;
  thinkingLevel: string | null;
  toolConfig: unknown;
  /** Set on a coder chat, which runs in its project's worktree. */
  projectId: string | null;
  /** Set on a subagent, which works in its parent's checkout. */
  parentSessionId?: string | null | undefined;
  /** The role a subagent was started as; null for a chat the user started. */
  agentRole?: string | null | undefined;
  /** Who opened the chat; "triage" is an issue reading nobody can answer for. */
  origin?: string | null | undefined;
}

export interface CreateChatAgentSessionOptions {
  userId: string;
  /** ChatSession.id from the DB. */
  sessionId: string;
  chatSession: ChatSessionModelConfig;
  /** Resolved model; falls back to the user's default chat model when omitted. */
  model?: { provider: string; name: string } | undefined;
  customInstructions: string | null;
  /**
   * Custom instructions for a coder session (`projectId` set), used instead of
   * `customInstructions`: guidance about a worktree is not guidance about a
   * conversation.
   */
  coderCustomInstructions?: string | null;
  /** Per-tool approval policies (`AppSettings.toolPolicies`). */
  toolPolicies: Record<string, string> | null | undefined;
  /** Per-category exposure (`AppSettings.toolExposure`). */
  toolExposure: ToolExposureConfig | null | undefined;
  /** The decision model that judges what `auto` would run on its own. */
  approvalDecisionModel?: DecisionModelRef | null | undefined;
  /**
   * Approval channel for the session's tool calls. Every call goes through the
   * gate this feeds (`lib/pi/tool-approval-extension.ts`).
   */
  emitApprovalRequest: (request: ApprovalRequest) => void;
  /**
   * Workspace-relative directory the agent works in. A coder chat passes its
   * worktree; every other chat leaves it unset and gets the workspace root.
   */
  workspaceCwd?: string | undefined;
  /** Which checkout `workspaceCwd` is, for the prompt a coder chat starts with. */
  checkoutMode?: ChatMode | undefined;
  /**
   * One build's shared row reads. Entry points create one and pass it to
   * `loadChatUserSettings` too, so the settings they read are the ones the
   * build bakes in. Without one, the build creates its own.
   */
  sessionContext?: SessionBuildContext | undefined;
}

/**
 * The trailer a coder chat starts with, or `null` when the instance has none.
 *
 * Read straight from the row rather than through `ensureAdminSettings`: this
 * runs while a session is being built, and a read must not create a row. The
 * `SAALE_*` variables are filled in here, so the prompt asks for finished text.
 */
async function readCommitAttributionLine(
  values: Readonly<Record<string, string | null | undefined>>,
  ctx?: SessionBuildContext,
): Promise<string | null> {
  const row = ctx
    ? await ctx.adminSettings()
    : await prisma.adminSettings.findUnique({
        where: { id: "global" },
        select: { commitAttributionEnabled: true, commitAttributionText: true },
      });
  if (!row) return null;
  const line = commitAttributionLine({
    enabled: row.commitAttributionEnabled,
    text: row.commitAttributionText,
  });
  return line === null ? null : resolveAttributionLine(line, values);
}

/** The prompt a session starts with: the coder one for a project chat. */
async function buildSessionPrompt(options: {
  userId: string;
  projectId: string | null;
  /** The role a subagent runs as. Its line follows the coder prompt. */
  agentRole?: string | null | undefined;
  /** A user-opened side chat: it reads its parent with `parent_chat`. */
  sideChat?: boolean | undefined;
  customInstructions: string | null;
  coderCustomInstructions: string | null | undefined;
  toolConfig: ToolConfig;
  toolExposure: ToolExposureConfig | null | undefined;
  /** A documents project writes files instead of building an app. */
  documents?: boolean | undefined;
  /** The project is shared with other accounts, so member messages need their note. */
  sharedProject?: boolean | undefined;
  checkoutMode?: ChatMode | undefined;
  /** What the `SAALE_*` variables hold for this chat, for the prompt. */
  sessionEnv: Record<string, string>;
  ctx: SessionBuildContext;
}): Promise<string> {
  const [sandboxEnvNames, searchSources, githubSource, visualsSkill] = await Promise.all([
    listSandboxEnvNames(options.userId, options.ctx),
    promptSearchSources(options.toolConfig, options.ctx),
    readStoredGithubSource(options.userId, options.ctx).catch((err: unknown) => {
      console.error(`Failed to read the GitHub source of ${options.userId} for its prompt:`, err);
      return "" as const;
    }),
    isBuiltinSkillName(VISUALS_SKILL),
  ]);
  // MCP tools are codemode's by default, so a user with servers needs the hint
  // even when every category they enabled is declared in full.
  const mcpServers = await loadUserMcpServers(
    options.userId,
    {
      scope: options.projectId ? "coder" : "chat",
      projectId: options.projectId,
      toolConfig: options.toolConfig,
      exposure: options.toolExposure,
    },
    options.ctx,
  ).catch((err: unknown) => {
    console.error(`Failed to load the MCP servers of ${options.userId} for its prompt:`, err);
    return { entries: [] };
  });
  const shared = {
    // A coder chat carries its own instructions: "answer in German" suits a
    // conversation but is not what a coding session needs to be told.
    customInstructions: options.projectId
      ? options.coderCustomInstructions
      : options.customInstructions,
    toolConfig: options.toolConfig,
    sandboxEnvNames,
    previewDomain: previewConfig().domain,
    codemodeTools:
      mcpServers.entries.length > 0 ||
      hasCodemodeCategory(options.toolConfig, options.toolExposure),
    ...(searchSources ? { searchSources } : {}),
    visualsSkill,
    githubApp: githubSource === "app",
  };
  const role = resolveSubagentRole(options.agentRole);
  const sideChatPrompt = options.sideChat
    ? "You are a side chat, opened by the user to ask about the main chat. " +
      "Read the main chat with `parent_chat` before answering questions about it, and change nothing."
    : null;
  const rolePrompt = (prompt: string): string =>
    [prompt, role?.identity, sideChatPrompt].filter(Boolean).join("\n\n");

  return rolePrompt(
    options.projectId
      ? buildCoderSystemPrompt({
          ...shared,
          checkout: options.checkoutMode,
          documents: options.documents ?? false,
          sharedProject: options.sharedProject ?? false,
          attribution: await readCommitAttributionLine(options.sessionEnv, options.ctx),
        })
      : buildAgentSystemPrompt(shared),
  );
}

/**
 * Create (or resume) the Pi agent session backing a chat session.
 *
 * The agent's transcript lives in the chat's own directory, so a session that
 * was evicted from the pool resumes its full history. including compaction
 * state. from the JSONL file.
 */
export async function createChatAgentSession(
  options: CreateChatAgentSessionOptions,
): Promise<{ session: AgentSession; sessionDir: string; modelRuntime: ModelRuntime }> {
  const { userId, sessionId, chatSession } = options;
  const sessionDir = getSessionDir(userId, sessionId);
  // One set of row reads for the whole build; entry points share theirs with
  // the settings they load before calling in here.
  const ctx = options.sessionContext ?? createSessionBuildContext(userId);

  const model = options.model ?? (await resolveChatModel(userId, chatSession, ctx));
  // A project chat layers its own switches over its project's over the account
  // defaults; a plain chat overrides the account's chat defaults.
  const stored = chatSession.toolConfig as ToolConfig | null;
  const project = chatSession.projectId
    ? await loadProjectChatDefaults(userId, chatSession.projectId)
    : null;
  // A subagent's role decides its tool set. The parent's config stays with the
  // parent, so a child only ever has what its role allows.
  const role = resolveSubagentRole(chatSession.agentRole);
  // A feature an admin switched off takes its categories with it: the tool is
  // not offered, and the prompt does not announce one.
  const toolConfig = role
    ? gateToolConfig(
        resolveSubagentToolConfig(role, stored as Record<string, unknown> | null) as ToolConfig,
        await loadUserFeatures(userId, ctx),
      )
    : (
        await loadChatToolConfigState(userId, chatSession, {
          ctx,
          projectToolConfig: project ? project.toolConfig : null,
        })
      ).effective;
  // A coder chat asks about less: its own policies stand open on the file tools,
  // and the gate judges its shell commands by the workspace.
  const basePolicies = chatSession.projectId
    ? resolveCoderToolPolicies(options.toolPolicies)
    : options.toolPolicies;
  // A subagent's role states its own policies. The coder defaults belong to the
  // parent chat.
  const toolPolicies = role
    ? resolveSubagentToolPolicies(role, options.toolPolicies)
    : basePolicies;

  const result = await createPersistentSession({
    userId,
    sessionId,
    sessionDir,
    ...(options.workspaceCwd ? { workspaceCwd: options.workspaceCwd } : {}),
    customTools: [],
    toolConfig,
    toolExposure: options.toolExposure,
    ...(model ? { modelProvider: model.provider, modelName: model.name } : {}),
    ...(chatSession.thinkingLevel ? { thinkingLevel: chatSession.thinkingLevel } : {}),
    emitApprovalRequest: options.emitApprovalRequest,
    toolPolicies,
    approvalDecisionModel: options.approvalDecisionModel,
    mcp: true,
    mcpScope: chatSession.projectId ? "coder" : "chat",
    ...(chatSession.projectId ? { projectId: chatSession.projectId } : {}),
    ...(chatSession.projectId ? { commandScope: "workspace" as const } : {}),
    ...(role?.readOnlyShell ? { readOnlyShell: true } : {}),
    ...(chatSession.origin === TRIAGE_CHAT_ORIGIN ? { unattended: true } : {}),
    parentSessionId: chatSession.parentSessionId,
    ...(chatSession.origin === SIDE_CHAT_ORIGIN && chatSession.parentSessionId
      ? { sideChatParentId: chatSession.parentSessionId }
      : {}),
    sessionContext: ctx,
    systemPrompt: await buildSessionPrompt({
      userId,
      projectId: chatSession.projectId,
      agentRole: chatSession.agentRole,
      sideChat: chatSession.origin === SIDE_CHAT_ORIGIN,
      customInstructions: options.customInstructions,
      coderCustomInstructions: options.coderCustomInstructions,
      toolConfig,
      toolExposure: options.toolExposure,
      ...(project ? { documents: project.documents, sharedProject: project.shared } : {}),
      ...(options.checkoutMode ? { checkoutMode: options.checkoutMode } : {}),
      sessionEnv: sessionEnvValues({
        sessionId,
        modelId: model?.name,
        modelProvider: model?.provider,
        thinkingLevel: chatSession.thinkingLevel,
      }),
      ctx,
    }),
  });

  return { session: result.session, sessionDir, modelRuntime: result.modelRuntime };
}
