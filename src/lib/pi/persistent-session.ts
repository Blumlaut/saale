import fs from "fs/promises";
import {
  SessionManager,
  type CreateAgentSessionResult,
  type ModelRuntime,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { createAgentResourceLoader, startSessionExtensions } from "./processing-state";
import { readPluginConfig } from "./plugins";
import { seedRenderNotes } from "./render-notes";
import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { createExtensionUiContext } from "@/lib/plugin-ui/ui-context";
import { createSaaleAgentSession, resolveAgentCwd } from "./agent-session";
import type { DecisionModelRef } from "./decision-model";
import { sessionWorkspace } from "./project-context";
import { buildSessionDeps, type ToolConfig } from "./session";
import type { SessionBuildContext } from "@/lib/session-context";
import type { ToolExposureConfig } from "./tool-categories";
import { thinkingLevelOption } from "./thinking-levels";
import type { ApprovalRequest } from "./tool-approval-gate";
import type { McpScope } from "@/lib/mcp/shared";

/**
 * Create a Pi agent session with file-based persistence.
 *
 * Uses SessionManager.continueRecent() which:
 * - Scans sessionDir for existing .jsonl files
 * - If found → loads full session history from disk (including compaction state)
 * - If not found → creates a fresh session with a new JSONL file
 *
 * The session file survives process restarts (stored on uploads_data volume).
 *
 * @param options.userId - The authenticated user's ID
 * @param options.sessionId - ChatSession.id from DB (used for tool resolution and directory naming)
 * @param options.sessionDir - Directory for Pi's JSONL session files (pi_sessions/{userId}/{sessionId}/)
 * @param options.workspaceCwd - Workspace-relative directory the agent works in (a coder chat's worktree)
 * @param options.customTools - Additional custom tools to register
 * @param options.toolConfig - Tool category configuration
 * @param options.toolExposure - Per-category exposure (how tools reach the model)
 * @param options.modelProvider - Model provider (e.g., "anthropic")
 * @param options.modelName - Model name (e.g., "claude-sonnet-4-5")
 * @param options.thinkingLevel - Thinking level for the model
 * @param options.systemPrompt - Custom system prompt (served via resource loader)
 * @param options.emitApprovalRequest - Approval channel for the session's tool calls
 * @param options.toolPolicies - Per-tool approval policies
 * @param options.mcp - Give the session its interactive tools: connect the user's MCP servers and gate every call
 */
export async function createPersistentSession(options: {
  userId: string;
  sessionId: string; // ChatSession.id from DB
  sessionDir: string; // pi_sessions/{userId}/{sessionId}/
  /** Workspace-relative directory the agent works in; the workspace root when omitted. */
  workspaceCwd?: string | undefined;
  customTools: ToolDefinition[];
  toolConfig?: ToolConfig;
  /** Per-category exposure (`AppSettings.toolExposure`). */
  toolExposure?: ToolExposureConfig | null | undefined;
  modelProvider?: string;
  modelName?: string;
  thinkingLevel?: string;
  /** System prompt served through the resource loader. */
  systemPrompt: string;
  /** Approval channel for the tools Pi extensions register; without it they are neither connected nor gated. */
  emitApprovalRequest?: ((request: ApprovalRequest) => void) | undefined;
  toolPolicies?: Record<string, string> | null | undefined;
  /** The decision model that judges what `auto` would run on its own. */
  approvalDecisionModel?: DecisionModelRef | null | undefined;
  /**
   * Judge shell commands by the workspace instead of the safety classifier.
   * Set for a coder chat, whose boundary is the workspace rather than a safe
   * command's read-only nature.
   */
  commandScope?: "workspace" | undefined;
  /** A read-only subagent: its shell runs reads and asks about the rest. */
  readOnlyShell?: boolean | undefined;
  /** The chat that started this one, when this session is a subagent. */
  parentSessionId?: string | null | undefined;
  /** Set for a user-opened side chat, so it can peek at its parent. */
  sideChatParentId?: string | null | undefined;
  /** Nobody can answer a card for this chat: a call that would ask is refused. */
  unattended?: boolean | undefined;
  /** Where the session runs, so only the servers switched on for it connect. */
  mcpScope: McpScope;
  /** The project the session runs in, so its own MCP servers connect too. */
  projectId?: string | null;
  mcp?: boolean;
  /** One build's shared row reads; the factory's entry points pass the one they created. */
  sessionContext?: SessionBuildContext | undefined;
}): Promise<CreateAgentSessionResult & { modelRuntime: ModelRuntime }> {
  // Ensure session directory exists
  await fs.mkdir(options.sessionDir, { recursive: true });

  // Build shared dependencies (model runtime, tools, model resolution)
  const { modelRuntime, allCustomTools, model } = await buildSessionDeps({
    userId: options.userId,
    sessionId: options.sessionId,
    customTools: options.customTools,
    toolConfig: options.toolConfig,
    toolExposure: options.toolExposure,
    toolPolicies: options.toolPolicies,
    modelProvider: options.modelProvider,
    modelName: options.modelName,
    ...(options.sessionContext ? { sessionContext: options.sessionContext } : {}),
    ...(options.sideChatParentId ? { sideChatParentId: options.sideChatParentId } : {}),
  });

  // The workspace the session works in: a coder chat's worktree, or the
  // workspace root every other chat gets. Its AGENTS.md and skills come with it.
  const workspace = sessionWorkspace(
    options.userId,
    resolveAgentCwd(options.userId, options.workspaceCwd),
  );

  // Create or resume file-based SessionManager.
  //
  // SessionManager.continueRecent() (session-manager.js:1354-1362):
  //   1. Calls findMostRecentSession() to scan sessionDir for .jsonl files
  //   2. If found → new SessionManager(cwd, dir, filePath, true) → setSessionFile()
  //      → loadEntriesFromFile() → builds full in-memory index from disk
  //   3. If not found → new SessionManager(cwd, dir, undefined, true) → newSession()
  //      → creates fresh session header and generates new file path
  //
  // Since each chat session has its own directory (pi_sessions/{userId}/{id}/)
  // with exactly one JSONL file, continueRecent() always finds the right file.
  //
  // The manager's cwd is only the JSONL store (and the value recorded in the
  // session header); the *agent* cwd that tool paths resolve against is set by
  // `createSaaleAgentSession` to the workspace root, or to the worktree a
  // coder chat passes as `workspaceCwd`.
  const sessionManager = SessionManager.continueRecent(
    options.sessionDir, // cwd. stored in session header
    options.sessionDir, // sessionDir. where JSONL files are written
  );

  // A chat whose only content is renders has no transcript yet, and the notes
  // appended then were dropped. Start this one with what the chat rendered.
  await seedRenderNotes({ sessionId: options.sessionId, sessionManager }).catch((err) => {
    console.error(`Failed to seed the render notes of ${options.sessionId}:`, err);
  });

  const result = await createSaaleAgentSession(options.userId, {
    sessionManager, // File-based. entries persist to JSONL
    ...(options.workspaceCwd ? { workspaceCwd: options.workspaceCwd } : {}),
    modelRuntime,
    noTools: "builtin",
    ...(model ? { model } : {}),
    customTools: allCustomTools,
    resourceLoader: await createAgentResourceLoader({
      prompt: options.systemPrompt,
      cwd: options.sessionDir,
      sessionId: options.sessionId,
      workspace,
      toolConfig: options.toolConfig,
      toolExposure: options.toolExposure,
      ...(options.sessionContext ? { sessionContext: options.sessionContext } : {}),
      ...(options.mcp && options.emitApprovalRequest
        ? {
            interactive: {
              userId: options.userId,
              sessionId: options.sessionId,
              toolPolicies: options.toolPolicies,
              decisionModel: options.approvalDecisionModel,
              mcpScope: options.mcpScope,
              ...(options.projectId ? { projectId: options.projectId } : {}),
              ...(options.commandScope ? { commandScope: options.commandScope } : {}),
              ...(options.readOnlyShell ? { readOnlyShell: true } : {}),
              ...(options.unattended ? { unattended: true } : {}),
              parentSessionId: options.parentSessionId,
              emitApprovalRequest: options.emitApprovalRequest,
            },
          }
        : {}),
    }),
    // Omitted when unset ("default") so Pi keeps the level recorded in the
    // session file, or its own default.
    ...thinkingLevelOption(options.thinkingLevel),
  });

  // Extensions connect on `session_start`. the user's MCP servers among them.
  // A chat can show what a plugin asks; an unattended run cannot, so it binds
  // without a UI context and every dialog is cancelled at once.
  const uiContext = options.mcp
    ? await buildUiContext(options.userId, options.sessionId, options.sessionContext)
    : null;
  await startSessionExtensions(result.session, uiContext ? { uiContext } : {});

  return { ...result, modelRuntime };
}

/** The chat's `ctx.ui`, when an admin has let plugins open dialogs. */
async function buildUiContext(
  userId: string,
  sessionId: string,
  ctx?: SessionBuildContext,
): Promise<ExtensionUIContext | null> {
  try {
    const config = await readPluginConfig(ctx);
    if (!config.enabled || !config.ui) return null;
    return createExtensionUiContext({ userId, sessionId });
  } catch (err) {
    console.error(`Failed to build the plugin UI context for ${sessionId}:`, err);
    return null;
  }
}
