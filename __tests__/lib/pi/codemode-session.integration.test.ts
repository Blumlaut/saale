/**
 * A chat's codemode script, end to end.
 *
 * Pi's codemode extension is the one place a Saale chat reaches its tools
 * through a script: the real extension, the real QuickJS sandbox and a real
 * agent session, with a scripted model in place of a provider. What is pinned
 * here is the surface a script written in a conversation depends on: `api()`,
 * the namespace and spelling forms Pi resolves, and the value a call comes back
 * as. Saale's own approval logic has its own tests.
 */

import { describe, it, expect, vi } from "vitest";
import { Type } from "typebox";
import {
  createAgentSession,
  ModelRuntime,
  SessionManager,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  InMemoryCredentialStore,
} from "@earendil-works/pi-ai";
import { createAgentResourceLoader, startSessionExtensions } from "@/lib/pi/processing-state";

vi.mock("@/lib/db", () => ({
  prisma: {
    mcpServer: { findMany: vi.fn(async () => []) },
    adminSettings: { findUnique: vi.fn(async () => null) },
  },
}));

/** A tool a script can call. Overrides add an exposure, a namespace or an output schema. */
function tool(
  name: string,
  overrides: Partial<ToolDefinition> = {},
  text = `ran ${name}`,
): ToolDefinition {
  return {
    name,
    label: name,
    description: `${name} does a thing`,
    parameters: Type.Object({}),
    execute: async () => ({ content: [{ type: "text" as const, text }], details: undefined }),
    ...overrides,
  } as unknown as ToolDefinition;
}

/** The script's output as the model reads it, from the tool result the run persisted. */
async function runScript(code: string, tools: ToolDefinition[]): Promise<string> {
  const faux = fauxProvider();
  const modelRuntime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
  });
  modelRuntime.registerNativeProvider(faux.provider);

  const resourceLoader = await createAgentResourceLoader({
    prompt: "You are Saale.",
    cwd: "/tmp/saale-codemode-test",
  });
  const { session } = await createAgentSession({
    sessionManager: SessionManager.inMemory("/tmp/saale-codemode-test"),
    modelRuntime,
    model: faux.getModel(),
    noTools: "builtin",
    customTools: tools,
    resourceLoader,
  });

  try {
    await startSessionExtensions(session);
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("codemode", { code })]),
      fauxAssistantMessage("done"),
    ]);
    await session.prompt("run it");

    const messages = session.agent.state.messages as Array<Record<string, unknown>>;
    const result = messages.find((message) => message.role === "toolResult") as
      { content: Array<{ text?: string }> } | undefined;
    return (result?.content ?? []).map((block) => block.text ?? "").join("\n");
  } finally {
    session.dispose();
  }
}

/** What the script returned, past the "Script completed" header. */
function output(result: string): string {
  expect(result).toContain("Script completed");
  return result.slice(result.indexOf("Output:") + "Output:".length).trim();
}

describe("a codemode script in a chat", () => {
  it("looks a tool up with api() and gets its structured result", async () => {
    const mail = tool("mail_list", {
      description: "List recent email in a folder",
      exposure: "codemode",
      parameters: Type.Object({ folder: Type.Optional(Type.String()) }),
      outputSchema: Type.Object({ items: Type.Array(Type.String()) }),
      execute: async () => ({
        content: [{ type: "text" as const, text: "two messages" }],
        structuredContent: { items: ["a", "b"] },
        details: undefined,
      }),
    });

    const result = await runScript(
      [
        'const docs = await api("mail_list");',
        'const call = await tools.mail_list({ folder: "inbox" });',
        "return { documented: docs.includes('mail_list'), call };",
      ].join("\n"),
      [mail],
    );

    // The declaration api() answers with is the one the script calls by.
    expect(output(result)).toContain('"documented":true');
    expect(output(result)).toContain('"items":["a","b"]');
  });

  it("reaches a tool through its namespace", async () => {
    const lookup = tool(
      "mcp__docs__lookup",
      {
        exposure: "codemode",
        namespace: { name: "mcp__docs", aliases: ["docs"] },
      },
      "found the page",
    );

    for (const code of [
      "return await tools.mcp__docs.lookup({});",
      "return await tools.mcp.docs.lookup({});",
      'return await tools.mcp__docs["lookup"]({});',
      'return await tools["mcp__docs"]["lookup"]({});',
    ]) {
      expect(await runScript(code, [lookup])).toContain("found the page");
    }
  });

  it("reaches a tool the script spells in another case", async () => {
    const mail = tool("mail_list", { exposure: "codemode" }, "listed");

    expect(await runScript("return await tools.Mail_List({});", [mail])).toContain("listed");
  });

  it("renders a failed call as a rejection the script can catch", async () => {
    const ok = tool("mail_list", { exposure: "codemode" }, "listed");
    const failing = {
      ...tool("mail_send", { exposure: "codemode" }),
      execute: async () => ({
        content: [{ type: "text" as const, text: "mailbox unavailable" }],
        details: undefined,
        isError: true,
      }),
    } as unknown as ToolDefinition;

    const result = await runScript(
      "const settled = await Promise.allSettled([tools.mail_list({}), tools.mail_send({})]); return settled.map((one) => one.status);",
      [ok, failing],
    );

    expect(output(result)).toBe('["fulfilled","rejected"]');
  });
});
