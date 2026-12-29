import { describe, it, expect, vi, beforeEach } from "vitest";

// The gate remembers the decision model's verdicts in Redis.
vi.mock("@/lib/redis", () => import("../../helpers/in-memory-redis"));

const mockIsAutoApproveActive = vi.fn();
vi.mock("@/lib/pi/auto-approve", () => ({
  isAutoApproveActive: (...args: unknown[]) => mockIsAutoApproveActive(...args),
}));

const mockPluginIdForPath = vi.fn();
vi.mock("@/lib/pi/plugins", () => ({
  pluginIdForPath: (filePath: string | null | undefined) => mockPluginIdForPath(filePath),
}));

const mockRequestToolApproval = vi.fn();
vi.mock("@/lib/pi/tool-approval-gate", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/pi/tool-approval-gate")>();
  return {
    ...actual,
    requestToolApproval: (...args: unknown[]) => mockRequestToolApproval(...args),
  };
});

import { resetMockRedis } from "../../helpers/in-memory-redis";
import { isApprovalScopeGranted } from "@/lib/pi/approval-scope";
import { createToolApprovalExtension } from "@/lib/pi/tool-approval-extension";
import type { ToolApprovalOptions } from "@/lib/pi/tool-approval-extension";

/** A tool as the extension sees it in the session's registry. */
interface RegistryTool {
  name: string;
  exposure?: "direct" | "codemode" | "deferred" | "model-only" | "hidden";
  readOnly?: boolean;
  namespace?: { name: string; aliases?: string[] };
  reachesTools?: (input: Record<string, unknown>) => "all" | readonly string[];
  /** The file that registered the tool, which is what attributes it to a plugin. */
  sourceInfo?: { path: string };
}

interface ToolCallEvent {
  toolName: string;
  toolCallId: string;
  parentToolCallId?: string;
  input: Record<string, unknown>;
}

type Handler = (
  event: ToolCallEvent,
  ctx: { signal?: AbortSignal | undefined; modelRegistry?: unknown },
) => Promise<unknown>;

/**
 * Unique ids per test: an approval scope grant outlives the call that created
 * it, so a repeated id would let one test's grant cover the next test's calls.
 */
let sequence = 0;
function uniqueId(prefix: string): string {
  sequence += 1;
  return `${prefix}-${sequence}`;
}

function setup(
  options: {
    tools?: RegistryTool[];
    active?: string[];
    gate?: Partial<ToolApprovalOptions>;
    /** What the gate's decision model lookup and call answer. */
    registry?: { found?: boolean; classify?: (context: unknown) => Promise<unknown> };
  } = {},
) {
  const handlers: Record<string, Handler> = {};
  const tools = options.tools ?? [];
  const pi = {
    on: (event: string, handler: Handler) => {
      handlers[event] = handler;
      return () => {};
    },
    getAllTools: () =>
      tools.map((tool) => ({
        name: tool.name,
        exposure: tool.exposure ?? "direct",
        ...(tool.readOnly ? { annotations: { readOnlyHint: true } } : {}),
        ...(tool.namespace ? { namespace: tool.namespace } : {}),
        ...(tool.reachesTools ? { reachesTools: tool.reachesTools } : {}),
        ...(tool.sourceInfo ? { sourceInfo: tool.sourceInfo } : {}),
      })),
    getActiveTools: () => options.active ?? tools.map((tool) => tool.name),
  };

  const sessionId = uniqueId("session");
  const emitApprovalRequest = vi.fn();
  const registry = {
    findOfType: () => (options.registry?.found === false ? undefined : { id: "kev" }),
    classify: (_model: unknown, context: unknown) =>
      options.registry?.classify
        ? options.registry.classify(context)
        : Promise.resolve({ answers: {}, stopReason: "error" }),
  };
  createToolApprovalExtension({
    userId: "user-1",
    sessionId,
    toolPolicies: null,
    emitApprovalRequest,
    ...options.gate,
  })(pi as never);

  const onToolCall = handlers["tool_call"];
  if (!onToolCall) throw new Error("the extension registered no tool_call handler");

  return {
    sessionId,
    emitApprovalRequest,
    call: (
      event: Omit<ToolCallEvent, "toolCallId"> & { toolCallId?: string },
      signal?: AbortSignal,
    ) =>
      onToolCall({ toolCallId: uniqueId("call"), ...event }, { signal, modelRegistry: registry }),
    onToolResult: handlers["tool_result"] as unknown as (
      event: Record<string, unknown>,
    ) => Promise<unknown>,
  };
}

describe("tool approval gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetMockRedis();
    mockIsAutoApproveActive.mockResolvedValue(false);
    mockRequestToolApproval.mockResolvedValue("approved");
    mockPluginIdForPath.mockImplementation((filePath: string | null | undefined) =>
      typeof filePath === "string" && filePath.startsWith("/plugins/pi-vcc/") ? "pi-vcc" : null,
    );
  });

  describe("policy", () => {
    it("blocks a tool the user turned off", async () => {
      const { call } = setup({ gate: { toolPolicies: { bash: "off" } } });
      const result = await call({ toolName: "bash", input: { command: "ls" } });
      expect(result).toEqual({ block: true, reason: expect.stringContaining("disabled") });
      expect(mockRequestToolApproval).not.toHaveBeenCalled();
    });

    it("runs a tool set to allow without asking", async () => {
      const { call } = setup({ gate: { toolPolicies: { mail_send: "allow" } } });
      expect(await call({ toolName: "mail_send", input: {} })).toBeUndefined();
      expect(mockRequestToolApproval).not.toHaveBeenCalled();
    });

    it("refuses a call that would ask when nobody can answer for the chat", async () => {
      const { call, emitApprovalRequest } = setup({
        gate: { toolPolicies: { mail_send: "ask" }, unattended: true },
      });
      const result = await call({ toolName: "mail_send", input: {} });
      expect(result).toEqual({ block: true, reason: expect.stringContaining("cannot ask") });
      expect(mockRequestToolApproval).not.toHaveBeenCalled();
      expect(emitApprovalRequest).not.toHaveBeenCalled();
    });

    it("asks for a tool set to ask and runs it once approved", async () => {
      const { call } = setup({ gate: { toolPolicies: { mail_send: "ask" } } });
      expect(await call({ toolName: "mail_send", input: { to: "a@b.c" } })).toBeUndefined();
      expect(mockRequestToolApproval).toHaveBeenCalledWith(
        expect.objectContaining({ toolName: "mail_send", args: { to: "a@b.c" } }),
      );
    });

    it("blocks a tool the user denied", async () => {
      mockRequestToolApproval.mockResolvedValue("denied");
      const { call } = setup({ gate: { toolPolicies: { mail_send: "ask" } } });
      expect(await call({ toolName: "mail_send", input: {} })).toEqual({
        block: true,
        reason: expect.stringContaining("denied"),
      });
    });

    it("reports a stopped run as stopped, not as a denial", async () => {
      mockRequestToolApproval.mockResolvedValue("aborted");
      const { call } = setup({ gate: { toolPolicies: { mail_send: "ask" } } });
      expect(await call({ toolName: "mail_send", input: {} })).toEqual({
        block: true,
        reason: expect.stringContaining("stopped"),
      });
    });

    it("follows a tool's catalog default when the user set nothing", async () => {
      // `read` ships allowed, `mail_send` ships as ask: neither is configured.
      const { call } = setup();
      expect(await call({ toolName: "read", input: { filePath: "a.txt" } })).toBeUndefined();
      expect(mockRequestToolApproval).not.toHaveBeenCalled();
      await call({ toolName: "mail_send", input: {} });
      expect(mockRequestToolApproval).toHaveBeenCalledTimes(1);
    });

    it("lets a read-only tool nobody configured run", async () => {
      const { call } = setup({ tools: [{ name: "plugin_stats", readOnly: true }] });
      expect(await call({ toolName: "plugin_stats", input: {} })).toBeUndefined();
      expect(mockRequestToolApproval).not.toHaveBeenCalled();
    });

    it("asks for a plugin tool that does not declare itself read-only", async () => {
      const { call } = setup({ tools: [{ name: "plugin_deploy" }] });
      await call({ toolName: "plugin_deploy", input: {} });
      expect(mockRequestToolApproval).toHaveBeenCalledTimes(1);
    });

    it("lets the user's policy override what a plugin tool declares", async () => {
      const { call } = setup({
        tools: [{ name: "plugin_stats", readOnly: true }],
        gate: { toolPolicies: { plugin_stats: "off" } },
      });
      expect(await call({ toolName: "plugin_stats", input: {} })).toEqual({
        block: true,
        reason: expect.stringContaining("disabled"),
      });
    });
  });

  describe("auto-approve window", () => {
    it("runs what would ask while /stfu is active", async () => {
      mockIsAutoApproveActive.mockResolvedValue(true);
      const { call } = setup({ gate: { toolPolicies: { mail_send: "ask" } } });
      expect(await call({ toolName: "mail_send", input: {} })).toBeUndefined();
      expect(mockRequestToolApproval).not.toHaveBeenCalled();
    });

    it("keeps a tool the user turned off blocked", async () => {
      mockIsAutoApproveActive.mockResolvedValue(true);
      const { call } = setup({ gate: { toolPolicies: { mail_send: "off" } } });
      expect(await call({ toolName: "mail_send", input: {} })).toEqual({
        block: true,
        reason: expect.stringContaining("disabled"),
      });
    });
  });

  describe("command-aware auto", () => {
    it("runs a safe bash command", async () => {
      const { call } = setup();
      expect(await call({ toolName: "bash", input: { command: "ls -la" } })).toBeUndefined();
      expect(mockRequestToolApproval).not.toHaveBeenCalled();
    });

    it("asks for a risky bash command", async () => {
      const { call } = setup();
      await call({ toolName: "bash", input: { command: "rm -rf /tmp/x" } });
      expect(mockRequestToolApproval).toHaveBeenCalledTimes(1);
    });

    it("treats a command-aware tool called without a command as risky", async () => {
      const { call } = setup();
      await call({ toolName: "bash", input: {} });
      expect(mockRequestToolApproval).toHaveBeenCalledTimes(1);
    });

    it("runs a command inside the workspace in a coder chat", async () => {
      const { call } = setup({
        gate: {
          commandScope: { root: "/w/user-1", cwd: "/w/user-1/projects/shop/worktrees/chat" },
        },
      });
      expect(await call({ toolName: "bash", input: { command: "rm -rf node_modules" } })).toBe(
        undefined,
      );
      expect(mockRequestToolApproval).not.toHaveBeenCalled();
    });

    it("asks about a command that leaves the workspace in a coder chat", async () => {
      const { call } = setup({
        gate: {
          commandScope: { root: "/w/user-1", cwd: "/w/user-1/projects/shop/worktrees/chat" },
        },
      });
      await call({ toolName: "bash", input: { command: "git push origin main" } });
      expect(mockRequestToolApproval).toHaveBeenCalledTimes(1);
    });

    it("runs a command that leaves the workspace when the user allowed the tool", async () => {
      const { call } = setup({
        gate: {
          toolPolicies: { bash: "allow" },
          commandScope: { root: "/w/user-1", cwd: "/w/user-1/projects/shop/worktrees/chat" },
        },
      });
      expect(await call({ toolName: "bash", input: { command: "git push" } })).toBeUndefined();
      expect(mockRequestToolApproval).not.toHaveBeenCalled();
    });

    it("judges infra_exec by its own classifier, not by the workspace", async () => {
      const { call } = setup({
        gate: {
          commandScope: { root: "/w/user-1", cwd: "/w/user-1/projects/shop/worktrees/chat" },
        },
      });
      expect(await call({ toolName: "infra_exec", input: { command: "ls" } })).toBeUndefined();
      await call({ toolName: "infra_exec", input: { command: "rm -rf /var/www" } });
      expect(mockRequestToolApproval).toHaveBeenCalledTimes(1);
    });

    // The decision model answers the question the command checks approximate:
    // its verdict is the decision, and only a missing answer falls back.
    it("runs a risky command the decision model judges safe", async () => {
      const { call } = setup({
        gate: {
          toolPolicies: { bash: "auto" },
          decisionModel: { provider: "custom-llamacpp", id: "kev" },
        },
        registry: {
          classify: async () => ({
            answers: { risky: { type: "bool", probability: 0.02 } },
            stopReason: "stop",
          }),
        },
      });

      expect(await call({ toolName: "bash", input: { command: "rm -rf /tmp/x" } })).toBeUndefined();
      expect(mockRequestToolApproval).not.toHaveBeenCalled();
    });

    it("asks about a safe command the decision model judges risky", async () => {
      const { call } = setup({
        gate: {
          toolPolicies: { bash: "auto" },
          decisionModel: { provider: "custom-llamacpp", id: "kev" },
        },
        registry: {
          classify: async () => ({
            answers: { risky: { type: "bool", probability: 0.93 } },
            stopReason: "stop",
          }),
        },
      });

      await call({ toolName: "bash", input: { command: "ls -la" } });
      expect(mockRequestToolApproval).toHaveBeenCalledTimes(1);
    });

    it("falls back to the command checks when the model is gone", async () => {
      const { call } = setup({
        gate: {
          toolPolicies: { bash: "auto" },
          decisionModel: { provider: "custom-llamacpp", id: "kev" },
        },
        registry: { found: false },
      });

      expect(await call({ toolName: "bash", input: { command: "ls -la" } })).toBeUndefined();
      await call({ toolName: "bash", input: { command: "rm -rf /tmp/x" } });
      expect(mockRequestToolApproval).toHaveBeenCalledTimes(1);
    });

    it("keeps the command checks when no decision model is configured", async () => {
      const { call } = setup({
        gate: { toolPolicies: { bash: "auto" } },
        registry: {
          classify: async () => ({
            answers: { risky: { type: "bool", probability: 0.93 } },
            stopReason: "stop",
          }),
        },
      });

      expect(await call({ toolName: "bash", input: { command: "ls -la" } })).toBeUndefined();
      expect(mockRequestToolApproval).not.toHaveBeenCalled();
    });

    it("treats auto on any other tool as allow", async () => {
      const { call } = setup({ gate: { toolPolicies: { write: "auto" } } });
      expect(await call({ toolName: "write", input: { filePath: "a.txt" } })).toBeUndefined();
      expect(mockRequestToolApproval).not.toHaveBeenCalled();
    });
  });

  describe("codemode scripts", () => {
    const REGISTRY: RegistryTool[] = [
      { name: "codemode", exposure: "model-only" },
      { name: "mail_send" },
      { name: "mail_search" },
      { name: "task_delete" },
    ];

    it("runs a script whose calls would not ask", async () => {
      const { call } = setup({
        tools: REGISTRY,
        gate: { toolPolicies: { mail_search: "allow" } },
      });
      const script = "await tools.mail_search({ query: 'x' })";
      expect(await call({ toolName: "codemode", input: { code: script } })).toBeUndefined();
      expect(mockRequestToolApproval).not.toHaveBeenCalled();
    });

    it("asks once, covering the calls that would ask on their own", async () => {
      const { call } = setup({ tools: REGISTRY, gate: { toolPolicies: { mail_search: "allow" } } });
      const script = "await tools.mail_search({ query: 'x' }); await tools.mail_send({ to: 'a' })";
      expect(await call({ toolName: "codemode", input: { code: script } })).toBeUndefined();
      expect(mockRequestToolApproval).toHaveBeenCalledTimes(1);
      expect(mockRequestToolApproval).toHaveBeenCalledWith(
        expect.objectContaining({
          toolName: "codemode",
          batch: { tools: ["mail_send"], dynamic: false },
        }),
      );
    });

    it("off blocks scripts outright", async () => {
      const { call } = setup({ tools: REGISTRY, gate: { toolPolicies: { codemode: "off" } } });
      expect(
        await call({ toolName: "codemode", input: { code: "await tools.mail_send({})" } }),
      ).toEqual({ block: true, reason: expect.stringContaining("disabled") });
    });

    it("allow runs the script as one step, whatever it reaches", async () => {
      const { call } = setup({ tools: REGISTRY, gate: { toolPolicies: { codemode: "allow" } } });
      expect(
        await call({ toolName: "codemode", input: { code: "await tools.mail_send({})" } }),
      ).toBeUndefined();
      expect(mockRequestToolApproval).not.toHaveBeenCalled();
    });

    it("ask always asks, even when nothing the script reaches would", async () => {
      const { call } = setup({
        tools: REGISTRY,
        gate: { toolPolicies: { codemode: "ask", mail_search: "allow" } },
      });
      expect(await call({ toolName: "codemode", input: { code: "1 + 1" } })).toBeUndefined();
      expect(mockRequestToolApproval).toHaveBeenCalledTimes(1);
      expect(mockRequestToolApproval).toHaveBeenCalledWith(
        expect.objectContaining({ toolName: "codemode" }),
      );
    });

    it("covers the announced calls after approval, and nothing else", async () => {
      const { call, sessionId } = setup({ tools: REGISTRY });
      const toolCallId = uniqueId("script");
      const script = "await tools.mail_send({ to: 'a' })";
      await call({ toolName: "codemode", toolCallId, input: { code: script } });

      expect(
        isApprovalScopeGranted({ sessionId, toolCallId: `${toolCallId}/1`, toolName: "mail_send" }),
      ).toBe(true);
      expect(
        isApprovalScopeGranted({
          sessionId,
          toolCallId: `${toolCallId}/1`,
          toolName: "task_delete",
        }),
      ).toBe(false);

      // A covered call runs without a second card.
      mockRequestToolApproval.mockClear();
      expect(
        await call({
          toolName: "mail_send",
          toolCallId: `${toolCallId}/1`,
          parentToolCallId: toolCallId,
          input: {},
        }),
      ).toBeUndefined();
      expect(mockRequestToolApproval).not.toHaveBeenCalled();

      // One the script did not announce asks for itself.
      await call({
        toolName: "task_delete",
        toolCallId: `${toolCallId}/2`,
        parentToolCallId: toolCallId,
        input: {},
      });
      expect(mockRequestToolApproval).toHaveBeenCalledTimes(1);
    });

    it("leaves a read-only plugin tool off the card, as a direct call does", async () => {
      const { call } = setup({
        tools: [...REGISTRY, { name: "plugin_lookup", readOnly: true }],
      });

      // Read-only runs on its own, so it is not a call the card has to cover.
      expect(await call({ toolName: "plugin_lookup", input: {} })).toBeUndefined();
      expect(mockRequestToolApproval).not.toHaveBeenCalled();

      // Nothing the script reaches would ask on its own, so it costs no click.
      expect(
        await call({ toolName: "codemode", input: { code: "await tools.plugin_lookup({})" } }),
      ).toBeUndefined();
      expect(mockRequestToolApproval).not.toHaveBeenCalled();
    });

    it("asks nothing for a script that only searches the catalog", async () => {
      const { call } = setup({ tools: REGISTRY });
      // Searching is how the model reaches a deferred tool. The script names none
      // of them, so there is nothing to put on a card; the calls it makes ask
      // for themselves, as a direct call would.
      expect(
        await call({
          toolName: "codemode",
          input: { code: "const found = await searchTools('mail'); return found;" },
        }),
      ).toBeUndefined();
      expect(mockRequestToolApproval).not.toHaveBeenCalled();
    });

    it("notes the tools a script can still pick by name", async () => {
      const { call } = setup({ tools: REGISTRY });
      await call({
        toolName: "codemode",
        input: { code: "await tools.mail_send({ to: 'a' }); await tools[pick()]({});" },
      });
      expect(mockRequestToolApproval).toHaveBeenCalledWith(
        expect.objectContaining({ batch: { tools: ["mail_send"], dynamic: true } }),
      );
    });

    it("covers a tool the script calls through its namespace", async () => {
      // Pi 1.9 lets a script write `tools.mcp__radius.members_list()`, which
      // calls `mcp__radius__members_list`. One card has to cover it, or the call
      // the user just approved asks again.
      const { call } = setup({
        tools: [
          ...REGISTRY,
          {
            name: "mcp__radius__members_list",
            namespace: { name: "mcp__radius", aliases: ["radius"] },
          },
        ],
      });

      for (const script of [
        "await tools.mcp__radius.members_list({})",
        "await tools.mcp.radius.members_list({})",
      ]) {
        await call({
          toolName: "codemode",
          toolCallId: uniqueId("script"),
          input: { code: script },
        });
      }

      expect(mockRequestToolApproval).toHaveBeenCalledTimes(2);
      expect(mockRequestToolApproval).toHaveBeenCalledWith(
        expect.objectContaining({
          batch: { tools: ["mcp__radius__members_list"], dynamic: false },
        }),
      );
    });

    it("covers a tool the script spells in another case or punctuation", async () => {
      const { call } = setup({ tools: REGISTRY });
      await call({
        toolName: "codemode",
        input: { code: "await tools.Mail_Send({ to: 'a' })" },
      });
      expect(mockRequestToolApproval).toHaveBeenCalledWith(
        expect.objectContaining({ batch: { tools: ["mail_send"], dynamic: false } }),
      );
    });

    it("leaves a call the script picked by name to ask for itself", async () => {
      const { call, sessionId } = setup({ tools: REGISTRY });
      const toolCallId = uniqueId("script");
      await call({
        toolName: "codemode",
        toolCallId,
        input: { code: "await tools[pick()]({});" },
      });
      expect(mockRequestToolApproval).not.toHaveBeenCalled();

      await call({
        toolName: "mail_send",
        toolCallId: `${toolCallId}/1`,
        parentToolCallId: toolCallId,
        input: { to: "a" },
      });
      expect(mockRequestToolApproval).toHaveBeenCalledTimes(1);
      expect(isApprovalScopeGranted({ sessionId, toolCallId, toolName: "mail_send" })).toBe(false);
    });

    it("releases the scope when the script's result arrives", async () => {
      const { call, onToolResult, sessionId } = setup({ tools: REGISTRY });
      const toolCallId = uniqueId("script");
      await call({
        toolName: "codemode",
        toolCallId,
        input: { code: "await tools.mail_send({})" },
      });
      expect(isApprovalScopeGranted({ sessionId, toolCallId, toolName: "mail_send" })).toBe(true);

      await onToolResult({ toolName: "codemode", toolCallId, input: {} });
      expect(isApprovalScopeGranted({ sessionId, toolCallId, toolName: "mail_send" })).toBe(false);
    });

    it("leaves a nested codemode call alone", async () => {
      const { call } = setup({ tools: REGISTRY });
      expect(
        await call({
          toolName: "codemode",
          parentToolCallId: "call-parent",
          input: { code: "await tools.mail_send({})" },
        }),
      ).toBeUndefined();
      expect(mockRequestToolApproval).not.toHaveBeenCalled();
    });
  });

  describe("tools that orchestrate other tools", () => {
    const REGISTRY: RegistryTool[] = [
      { name: "plugin_write" },
      { name: "plugin_delete" },
      { name: "plugin_lookup", readOnly: true },
      { name: "plugin_chain", reachesTools: () => ["plugin_write"] },
      { name: "plugin_lookup_chain", reachesTools: () => ["plugin_lookup"] },
      { name: "plugin_wide_chain", reachesTools: () => "all" },
    ];

    it("asks once, covering the calls its declaration reaches", async () => {
      const { call } = setup({ tools: REGISTRY });
      expect(await call({ toolName: "plugin_chain", input: {} })).toBeUndefined();
      expect(mockRequestToolApproval).toHaveBeenCalledTimes(1);
      expect(mockRequestToolApproval).toHaveBeenCalledWith(
        expect.objectContaining({
          toolName: "plugin_chain",
          batch: { tools: ["plugin_write"], dynamic: false },
        }),
      );
    });

    it("covers the announced calls after approval, and nothing else", async () => {
      const { call, sessionId } = setup({ tools: REGISTRY });
      const toolCallId = uniqueId("chain");
      await call({ toolName: "plugin_chain", toolCallId, input: {} });
      expect(
        isApprovalScopeGranted({
          sessionId,
          toolCallId: `${toolCallId}/1`,
          toolName: "plugin_write",
        }),
      ).toBe(true);

      mockRequestToolApproval.mockClear();
      expect(
        await call({
          toolName: "plugin_write",
          toolCallId: `${toolCallId}/1`,
          parentToolCallId: toolCallId,
          input: {},
        }),
      ).toBeUndefined();
      expect(mockRequestToolApproval).not.toHaveBeenCalled();

      await call({
        toolName: "plugin_delete",
        toolCallId: `${toolCallId}/2`,
        parentToolCallId: toolCallId,
        input: {},
      });
      expect(mockRequestToolApproval).toHaveBeenCalledTimes(1);
    });

    it("releases the scope when the call's result arrives", async () => {
      const { call, onToolResult, sessionId } = setup({ tools: REGISTRY });
      const toolCallId = uniqueId("chain");
      await call({ toolName: "plugin_chain", toolCallId, input: {} });
      expect(isApprovalScopeGranted({ sessionId, toolCallId, toolName: "plugin_write" })).toBe(
        true,
      );

      await onToolResult({ toolName: "plugin_chain", toolCallId, input: {} });
      expect(isApprovalScopeGranted({ sessionId, toolCallId, toolName: "plugin_write" })).toBe(
        false,
      );
    });

    it("covers nothing when the declaration reaches everything", async () => {
      const { call, sessionId } = setup({ tools: REGISTRY });
      const toolCallId = uniqueId("chain");
      await call({ toolName: "plugin_wide_chain", toolCallId, input: {} });
      // The card names no calls, because a card cannot name every tool.
      expect(mockRequestToolApproval).toHaveBeenCalledWith(
        expect.objectContaining({ toolName: "plugin_wide_chain" }),
      );
      expect(mockRequestToolApproval.mock.calls[0]?.[0]).not.toHaveProperty("batch");
      expect(isApprovalScopeGranted({ sessionId, toolCallId, toolName: "plugin_write" })).toBe(
        false,
      );
    });

    it("reaches the tools of a namespace its words contain", async () => {
      const { call } = setup({
        tools: [
          ...REGISTRY,
          { name: "mcp__docs__search", namespace: { name: "mcp__docs" } },
          { name: "docs_chain", reachesTools: () => ["mcp__docs__se"] },
        ],
      });
      await call({ toolName: "docs_chain", input: {} });
      expect(mockRequestToolApproval).toHaveBeenCalledWith(
        expect.objectContaining({ batch: { tools: ["mcp__docs__search"], dynamic: false } }),
      );
    });

    it("runs on auto when nothing it reaches would ask", async () => {
      const { call } = setup({
        tools: REGISTRY,
        gate: { toolPolicies: { plugin_lookup_chain: "auto" } },
      });
      expect(await call({ toolName: "plugin_lookup_chain", input: {} })).toBeUndefined();
      expect(mockRequestToolApproval).not.toHaveBeenCalled();
    });

    it("leaves a nested call to its own policy", async () => {
      const { call } = setup({ tools: REGISTRY });
      await call({
        toolName: "plugin_chain",
        parentToolCallId: "call-parent",
        input: {},
      });
      expect(mockRequestToolApproval).toHaveBeenCalledTimes(1);
      expect(mockRequestToolApproval.mock.calls[0]?.[0]).not.toHaveProperty("batch");
    });

    it("holds the call when the declaration cannot be read", async () => {
      const { call } = setup({
        tools: [
          {
            name: "broken_chain",
            reachesTools: () => {
              throw new Error("bad input");
            },
          },
        ],
      });
      expect(await call({ toolName: "broken_chain", input: {} })).toBeUndefined();
      expect(mockRequestToolApproval).toHaveBeenCalledTimes(1);
      expect(mockRequestToolApproval.mock.calls[0]?.[0]).not.toHaveProperty("batch");
    });
  });

  describe("MCP tools", () => {
    const SERVERS = { docs: "ask" as const, wiki: "allow" as const, mail: "off" as const };

    it("asks for a tool on an ask server", async () => {
      const { call } = setup({ gate: { mcpServerPolicies: SERVERS } });
      await call({ toolName: "mcp__docs__search", input: {} });
      expect(mockRequestToolApproval).toHaveBeenCalledTimes(1);
    });

    it("runs a tool on an allow server", async () => {
      const { call } = setup({ gate: { mcpServerPolicies: SERVERS } });
      expect(await call({ toolName: "mcp__wiki__search", input: {} })).toBeUndefined();
    });

    it("blocks a tool on an off server, calling it disabled", async () => {
      const { call } = setup({ gate: { mcpServerPolicies: SERVERS } });
      expect(await call({ toolName: "mcp__mail__send", input: {} })).toEqual({
        block: true,
        reason: expect.stringContaining("disabled"),
      });
    });

    it("lets a per-tool policy override the server's", async () => {
      const { call } = setup({
        gate: { mcpServerPolicies: SERVERS, toolPolicies: { mcp__docs__search: "allow" } },
      });
      expect(await call({ toolName: "mcp__docs__search", input: {} })).toBeUndefined();
      expect(mockRequestToolApproval).not.toHaveBeenCalled();
    });

    it("fails closed for a server it does not know", async () => {
      const { call } = setup({ gate: { mcpServerPolicies: SERVERS } });
      await call({ toolName: "mcp__unknown__run", input: {} });
      expect(mockRequestToolApproval).toHaveBeenCalledTimes(1);
    });
  });

  describe("plugin tools", () => {
    const pluginTool: RegistryTool = {
      name: "vcc_recall",
      sourceInfo: { path: "/plugins/pi-vcc/src/tools/recall.ts" },
    };

    it("runs a plugin tool the admin allowed without asking", async () => {
      const { call } = setup({
        tools: [pluginTool],
        gate: { pluginPolicies: { "pi-vcc": "allow" } },
      });
      expect(await call({ toolName: "vcc_recall", input: { query: "x" } })).toBeUndefined();
      expect(mockRequestToolApproval).not.toHaveBeenCalled();
    });

    it("asks for a plugin tool with no policy and nothing declared", async () => {
      const { call } = setup({ tools: [pluginTool] });
      await call({ toolName: "vcc_recall", input: {} });
      expect(mockRequestToolApproval).toHaveBeenCalledWith(
        expect.objectContaining({ toolName: "vcc_recall" }),
      );
    });

    it("runs a plugin tool that declares itself read-only", async () => {
      const { call } = setup({
        tools: [{ ...pluginTool, readOnly: true }],
      });
      expect(await call({ toolName: "vcc_recall", input: {} })).toBeUndefined();
      expect(mockRequestToolApproval).not.toHaveBeenCalled();
    });

    it("prefers the user's policy over the plugin default", async () => {
      const { call } = setup({
        tools: [pluginTool],
        gate: { toolPolicies: { vcc_recall: "ask" }, pluginPolicies: { "pi-vcc": "allow" } },
      });
      await call({ toolName: "vcc_recall", input: {} });
      expect(mockRequestToolApproval).toHaveBeenCalledTimes(1);
    });

    it("blocks a plugin tool the admin set to off", async () => {
      const { call } = setup({
        tools: [pluginTool],
        gate: { pluginPolicies: { "pi-vcc": "off" } },
      });
      const result = await call({ toolName: "vcc_recall", input: {} });
      expect(result).toEqual({ block: true, reason: expect.stringContaining("disabled") });
      expect(mockRequestToolApproval).not.toHaveBeenCalled();
    });
  });

  it("passes the run's abort signal to the approval wait", async () => {
    const controller = new AbortController();
    const { call } = setup({ gate: { toolPolicies: { mail_send: "ask" } } });
    await call({ toolName: "mail_send", input: {} }, controller.signal);
    expect(mockRequestToolApproval).toHaveBeenCalledWith(
      expect.objectContaining({ signal: controller.signal }),
    );
  });
});
