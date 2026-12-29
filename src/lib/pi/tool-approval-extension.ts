/**
 * The approval gate: the one place a tool call is allowed, blocked or put to
 * the user.
 *
 * Pi runs a `tool_call` handler for every call before it executes, whichever
 * way the tool was registered: Saale's own tools, Pi's built-ins, the tools a
 * plugin or an MCP server registers after the session exists, and the nested
 * calls a codemode script makes through `ctx.executeTool()` (those carry
 * `parentToolCallId`). Gating here rather than wrapping the definitions is what
 * makes the policies apply to the whole set, including tools that did not exist
 * when the session was built.
 *
 * The decision, in order:
 *
 * 1. `off`. blocked, and not even auto-approve mode re-enables it.
 * 2. Auto-approve mode (`/stfu`) is on for this chat. everything that would ask
 *    runs. still never a tool set to `off`.
 * 3. A tool that orchestrates other tools: its call is the approval unit. The
 *    card lists the calls that would ask on their own, and one click stands in
 *    for all of them (see `approval-scope.ts`). A codemode script announces its
 *    calls in its source; any other tool declares them with `reachesTools`.
 * 4. A call already covered by the approval the user gave. runs.
 * 5. `auto` on a command-aware tool (`bash`, `infra_exec`). the command decides;
 *    risky ones ask, safe ones run. A decision model, when one is configured,
 *    answers that question instead and the command checks stay its fallback. A
 *    coder chat judges the command by the workspace instead (see
 *    `escapesWorkspace`).
 * 6. `ask`. the user decides.
 * 7. `allow`. runs.
 *
 * A plugin's tool follows the approval default its admin gave the plugin. One
 * nobody configured has no catalog entry and no plugin default, so its own
 * declaration decides: read-only is harmless and runs, and anything that can
 * write or reach outside the workspace asks. Unknown stays `ask` — fail closed.
 */

import type {
  ExtensionAPI,
  ExtensionContext,
  ExtensionFactory,
  ToolCallEvent,
  ToolCallEventResult,
} from "@earendil-works/pi-coding-agent";
import type { McpToolPolicy } from "@/lib/mcp/shared";
import { grantApprovalScope, isApprovalScopeGranted, releaseApprovalScope } from "./approval-scope";
import { isAutoApproveActive } from "./auto-approve";
import { classifyCommand, escapesWorkspace, type WorkspaceScope } from "./command-classifier";
import { pluginIdForPath } from "./plugins";
import { readScriptToolReferences, resolveReferencedTools } from "./codemode-script";
import { judgeToolCall, type DecisionModelRef } from "./decision-model";
import {
  APPROVAL_TIMEOUT_MS,
  requestToolApproval,
  type ApprovalRequest,
} from "./tool-approval-gate";
import { CODEMODE_TOOL_NAME, type PluginToolPolicy, type ToolPolicy } from "./tool-infos";
import { resolveToolPolicy, type ToolIntrinsicAccess, type ToolPolicyContext } from "./tool-policy";

/** Tools whose "auto" policy is decided from the command they run. */
const COMMAND_AWARE_TOOLS = new Set(["infra_exec", "bash"]);

/** The command-aware tools that run inside the workspace, so its scope can be judged. */
const WORKSPACE_COMMAND_TOOLS = new Set(["bash"]);

export interface ToolApprovalOptions {
  userId: string;
  /** ChatSession/agent session id the approval card is published under. */
  sessionId: string;
  /** The user's per-tool policies (`AppSettings.toolPolicies`). */
  toolPolicies: Record<string, string> | null | undefined;
  /** Policy per MCP server, keyed by `mcpNameKey(name)`. */
  mcpServerPolicies?: Record<string, McpToolPolicy>;
  /** Approval default per plugin, keyed by plugin id. */
  pluginPolicies?: Record<string, PluginToolPolicy>;
  /**
   * The workspace a coder chat works in. Given, a shell command is judged by
   * whether it stays inside it instead of by the safety classifier.
   */
  commandScope?: WorkspaceScope | undefined;
  /**
   * The session may only read with its shell. Given, a command runs when
   * `classifyCommand` reads it as a read, and anything else is put to the user
   * whatever the chat's own policy for the tool says.
   */
  readOnlyShell?: boolean | undefined;
  /** Where an approval request goes: the web session bus, a Telegram card, … */
  emitApprovalRequest: (request: ApprovalRequest) => void;
  /** Nobody can answer a card for this chat, so a call that would ask is refused. */
  unattended?: boolean | undefined;
  /** The chat that started this one, when this session is a subagent. */
  parentSessionId?: string | null | undefined;
  /**
   * The decision model that judges what `auto` would run on its own. Unset, the
   * command checks decide (`classifyCommand`).
   */
  decisionModel?: DecisionModelRef | null | undefined;
}

/** Build the gate applied to every tool call of a session. */
export function createToolApprovalExtension(options: ToolApprovalOptions): ExtensionFactory {
  const policies: ToolPolicyContext = {
    toolPolicies: options.toolPolicies,
    ...(options.mcpServerPolicies ? { mcpServerPolicies: options.mcpServerPolicies } : {}),
    ...(options.pluginPolicies ? { pluginPolicies: options.pluginPolicies } : {}),
  };

  return (pi) => {
    pi.on("tool_call", async (event, ctx) => {
      try {
        return await decideCall(event, ctx, pi, policies, options);
      } catch (err) {
        // A handler that throws takes the whole run down with it. Refusing the
        // one call is the answer this gate never turns into a yes, and the chat
        // carries on to whatever the model does next.
        console.error(`Failed to decide the approval for tool "${event.toolName}":`, err);
        return {
          block: true,
          reason: `Tool call "${event.toolName}" was blocked: Saale could not decide its approval.`,
        };
      }
    });

    // The call has finished (or was aborted): its approval covers nothing.
    pi.on("tool_result", (event) => {
      if (!event.parentToolCallId) releaseApprovalScope(options.sessionId, event.toolCallId);
      return undefined;
    });
  };
}

/**
 * One call's decision.
 *
 * Kept in its own function so the handler above can answer a failure anywhere
 * in it with a block, rather than letting the error reach the run.
 */
async function decideCall(
  event: ToolCallEvent,
  ctx: ExtensionContext,
  pi: ExtensionAPI,
  policies: ToolPolicyContext,
  options: ToolApprovalOptions,
): Promise<ToolCallEventResult | undefined> {
  const toolName = event.toolName;
  const input = event.input as Record<string, unknown>;
  const policy = resolveToolPolicy(toolName, policies, toolAccess(pi, toolName));

  if (policy === "off") {
    return { block: true, reason: `Tool "${toolName}" is disabled in the settings.` };
  }

  // Accepting everything that would ask; `off` never comes back this way. A
  // subagent inherits the mode from the chat that handed it the work.
  if (await isAutoApproveActive(options.userId, options.sessionId)) return undefined;
  if (
    options.parentSessionId &&
    (await isAutoApproveActive(options.userId, options.parentSessionId))
  ) {
    return undefined;
  }

  // A tool that orchestrates other tools is one decision covering the calls it
  // announces: a script names them in its source, a tool declares them.
  if (!event.parentToolCallId) {
    if (toolName === CODEMODE_TOOL_NAME) {
      return decideScript({
        policy,
        toolCallId: event.toolCallId,
        input,
        pi,
        context: policies,
        gate: options,
        signal: ctx.signal,
      });
    }
    const reach = declaredReach({ toolName, input, pi, context: policies });
    if (reach) {
      return approveOrchestratedCall({
        policy,
        toolCallId: event.toolCallId,
        toolName,
        input,
        ...reach,
        gate: options,
        signal: ctx.signal,
      });
    }
  }

  // The user already approved this call as part of the call that
  // announced it; asking again would undo the one-click decision.
  if (
    isApprovalScopeGranted({
      sessionId: options.sessionId,
      toolCallId: event.toolCallId,
      toolName,
    })
  ) {
    return undefined;
  }

  // A read-only child's shell runs what the classifier reads as a read, and puts
  // anything else to a person. The role outranks the chat's own policy for the
  // tool, so an "allow" cannot hand a scout a writer.
  if (options.readOnlyShell && WORKSPACE_COMMAND_TOOLS.has(toolName)) {
    const command = typeof input.command === "string" ? input.command : "";
    if (!command || classifyCommand(command).safety === "risky") {
      return ask({
        toolCallId: event.toolCallId,
        toolName,
        input,
        gate: options,
        signal: ctx.signal,
      });
    }
  }

  if (policy === "auto") {
    // "auto" on a tool whose decision is not made from its arguments is
    // just "allow".
    if (!COMMAND_AWARE_TOOLS.has(toolName)) return undefined;
    const command = typeof input.command === "string" ? input.command : "";

    // From here a read-only child only ever has a read to judge.
    if (options.readOnlyShell && WORKSPACE_COMMAND_TOOLS.has(toolName)) return undefined;
    if (options.commandScope && WORKSPACE_COMMAND_TOOLS.has(toolName)) {
      // A coder chat's boundary is the workspace, so work inside it runs and
      // a command that leaves it follows the user's own policy for the tool.
      if (command && !escapesWorkspace(command, options.commandScope)) return undefined;
      if (policies.toolPolicies?.[toolName] === "allow") return undefined;
    } else {
      const verdict = options.decisionModel
        ? await judgeToolCall({
            model: options.decisionModel,
            registry: ctx.modelRegistry,
            toolName,
            input,
            signal: ctx.signal,
          })
        : null;
      if (verdict === "safe") return undefined;
      // Only an answer the model did not give falls back to the command checks:
      // a "risky" verdict is the model asking for the user.
      if (verdict === null) {
        const classification = command
          ? classifyCommand(command)
          : { safety: "risky" as const, reason: "no command provided" };
        if (classification.safety !== "risky") return undefined;
      }
    }
  } else if (policy !== "ask") {
    return undefined;
  }

  return ask({
    toolCallId: event.toolCallId,
    toolName,
    input,
    gate: options,
    signal: ctx.signal,
  });
}

/** Put one call to the user, and turn the answer into a block or a pass. */
async function ask(options: {
  toolCallId: string;
  toolName: string;
  input: Record<string, unknown>;
  gate: ToolApprovalOptions;
  signal?: AbortSignal | undefined;
  batch?: { tools: string[]; dynamic?: boolean };
}): Promise<{ block: true; reason: string } | undefined> {
  const { toolCallId, toolName } = options;
  if (options.gate.unattended) {
    return {
      block: true,
      reason: `Tool call "${toolName}" needs a person to approve it, and this chat cannot ask.`,
    };
  }
  const outcome = await requestToolApproval({
    toolCallId,
    toolName,
    userId: options.gate.userId,
    sessionId: options.gate.sessionId,
    args: options.input,
    emitApprovalRequest: options.gate.emitApprovalRequest,
    parentSessionId: options.gate.parentSessionId,
    signal: options.signal,
    ...(options.batch ? { batch: options.batch } : {}),
  });

  if (outcome === "aborted") {
    return { block: true, reason: `The run was stopped while "${toolName}" awaited approval.` };
  }
  if (outcome !== "approved") {
    return {
      block: true,
      reason: `Tool call "${toolName}" was denied by the user (approval timed out or was rejected).`,
    };
  }
  return undefined;
}

/**
 * Decide a codemode script.
 *
 * What the call covers is read from the script's source, so a call to a tool
 * the script reaches by a computed name is not covered and asks for itself. The
 * card says so, so an approval never reads as a blanket one.
 *
 * A script that searches the catalog costs no click: the only calls a card could
 * name are the ones the source shows, and `searchTools` shows none.
 */
async function decideScript(options: {
  policy: ToolPolicy;
  toolCallId: string;
  input: Record<string, unknown>;
  pi: ExtensionAPI;
  context: ToolPolicyContext;
  gate: ToolApprovalOptions;
  signal: AbortSignal | undefined;
}): Promise<{ block: true; reason: string } | undefined> {
  const code = typeof options.input.code === "string" ? options.input.code : "";
  const references = readScriptToolReferences(code);
  return approveOrchestratedCall({
    policy: options.policy,
    toolCallId: options.toolCallId,
    toolName: CODEMODE_TOOL_NAME,
    input: options.input,
    covered: referencedCallsNeedingApproval(references, options.pi, options.context),
    dynamic: references.dynamic,
    gate: options.gate,
    signal: options.signal,
  });
}

/**
 * Decide a call that goes on to run other tools.
 *
 * Each call it makes carries its own policy, so gating them one by one puts a
 * card in front of the user per call — the same decision, asked N times. The
 * call is the approval unit instead: the card lists the calls that would ask on
 * their own, and the answer covers exactly those (`approval-scope.ts`).
 */
async function approveOrchestratedCall(options: {
  policy: ToolPolicy;
  toolCallId: string;
  toolName: string;
  input: Record<string, unknown>;
  /** The calls it announces that would each ask for approval on their own. */
  covered: string[];
  /** It can also reach calls it does not announce, which ask for themselves. */
  dynamic: boolean;
  gate: ToolApprovalOptions;
  signal?: AbortSignal | undefined;
}): Promise<{ block: true; reason: string } | undefined> {
  // Allowed: it runs as one step, and every call it makes follows its own
  // policy — that is what the rest of this gate is for.
  if (options.policy === "allow") return undefined;

  // "auto" (the default): only a decision to make when it reaches something
  // that would ask for itself.
  if (options.policy === "auto" && options.covered.length === 0) return undefined;

  const denied = await ask({
    toolCallId: options.toolCallId,
    toolName: options.toolName,
    input: options.input,
    gate: options.gate,
    signal: options.signal,
    ...(options.covered.length > 0
      ? { batch: { tools: options.covered, dynamic: options.dynamic } }
      : {}),
  });
  if (denied) return denied;

  // The approval stands in for every covered call it goes on to make; anything
  // else still asks for itself.
  if (options.covered.length > 0) {
    grantApprovalScope({
      sessionId: options.gate.sessionId,
      toolCallId: options.toolCallId,
      tools: options.covered,
      expiresAt: Date.now() + APPROVAL_TIMEOUT_MS,
    });
  }
  return undefined;
}

/**
 * What a call of a tool that orchestrates others announces, from the tool's own
 * `reachesTools` declaration. `null` when the tool declares nothing, so the
 * call is decided by its policy alone.
 */
function declaredReach(options: {
  toolName: string;
  input: Record<string, unknown>;
  pi: ExtensionAPI;
  context: ToolPolicyContext;
}): { covered: string[]; dynamic: boolean } | null {
  const tool = options.pi.getAllTools().find((candidate) => candidate.name === options.toolName);
  if (!tool?.reachesTools) return null;

  let reach: "all" | readonly string[];
  try {
    reach = tool.reachesTools(options.input);
  } catch (err) {
    // The declaration is the tool's own reading of its arguments, so a broken
    // one is not a reason to hold the call: it runs, and its calls ask.
    console.error(`Failed to read what "${options.toolName}" reaches:`, err);
    return null;
  }

  // Everything: there is nothing to name on a card, and covering every tool
  // would hand out decisions the user was never shown.
  if (reach === "all") return { covered: [], dynamic: true };

  const named = toolsNamedBy(reach, options.pi);
  return { covered: callsNeedingApproval(named, options.pi, options.context), dynamic: false };
}

/**
 * The tools a declaration's words name: a word names every tool whose name it
 * contains, and every tool in a namespace it contains. Pi's own rule for
 * `reachesTools`.
 */
function toolsNamedBy(words: readonly string[], pi: ExtensionAPI): string[] {
  const callable = new Set(callableToolNames(pi));
  const named: string[] = [];
  for (const tool of pi.getAllTools()) {
    if (!callable.has(tool.name)) continue;
    const names = [
      tool.name,
      ...(tool.namespace ? [tool.namespace.name, ...(tool.namespace.aliases ?? [])] : []),
    ];
    if (words.some((word) => word !== "" && names.some((name) => word.includes(name)))) {
      named.push(tool.name);
    }
  }
  return named;
}

/**
 * What a tool's registration says about it: its own declaration, and the plugin
 * that registered it when it came from one.
 */
function toolAccess(pi: ExtensionAPI, toolName: string): ToolIntrinsicAccess {
  const tool = pi.getAllTools().find((candidate) => candidate.name === toolName);
  return {
    readOnly: tool?.annotations?.readOnlyHint === true,
    pluginId: pluginIdForPath(tool?.sourceInfo?.path),
  };
}

/**
 * Which of these tools would each ask for approval when called on their own.
 *
 * Command-aware `auto` tools stay out: their decision is made from the command
 * they are called with, which only exists at the call.
 */
function callsNeedingApproval(
  toolNames: readonly string[],
  pi: ExtensionAPI,
  context: ToolPolicyContext,
): string[] {
  return toolNames.filter(
    (toolName) => resolveToolPolicy(toolName, context, toolAccess(pi, toolName)) === "ask",
  );
}

/**
 * The tools a script reaches that would each ask for approval on their own.
 *
 * Only names the source shows count. A script that picks a tool by a computed
 * name reaches something this answer cannot see, so that call asks for itself
 * when it happens — a card up front would cover calls the script may never make.
 */
function referencedCallsNeedingApproval(
  references: { keys: readonly string[] },
  pi: ExtensionAPI,
  context: ToolPolicyContext,
): string[] {
  return callsNeedingApproval(
    resolveReferencedTools(references.keys, callableToolNames(pi)),
    pi,
    context,
  );
}

/**
 * The tools a script may call, by Pi's own rule for `ctx.executeTool()`: the
 * active `direct` tools plus every registered `codemode`/`deferred` tool.
 * `codemode` itself is `model-only`, so it is never in the set.
 */
function callableToolNames(pi: ExtensionAPI): string[] {
  const active = new Set(pi.getActiveTools());
  return pi
    .getAllTools()
    .filter(
      (tool) =>
        tool.exposure === "codemode" ||
        tool.exposure === "deferred" ||
        (tool.exposure === "direct" && active.has(tool.name)),
    )
    .map((tool) => tool.name);
}
