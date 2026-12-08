import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import http from "node:http";
import { Type } from "typebox";

/**
 * A file shared from inside a script, all the way through Pi.
 *
 * The unit tests drive the recorder's hooks directly. This drives the path a
 * chat actually takes: the model answers with a `codemode` call, Pi runs the
 * script, the script calls `show_file`, and the call reaches the recorder with
 * the id Pi gives it (`<script call>/<n>`). A session where that does not happen
 * is a chat where `show_file` delivers nothing.
 */

const mockFindMany = vi.fn();
vi.mock("@/lib/db", () => ({
  prisma: { mcpServer: { findMany: (...args: unknown[]) => mockFindMany(...args) } },
}));

import {
  ModelRuntime,
  SessionManager,
  SettingsManager,
  createAgentSession,
  defineTool,
} from "@earendil-works/pi-coding-agent";
import { createAgentResourceLoader, startSessionExtensions } from "@/lib/pi/processing-state";
import { takeNestedCalls } from "@/lib/pi/nested-attachments";

const SESSION_ID = "nested-share-integration";
const PORT = 36_918;

/** The script the model writes: one `show_file` call, only its output kept. */
const SCRIPT = `
const file = await tools.show_file({ filePath: "out/build.zip", description: "the build" });
console.log(JSON.stringify(file));
`;

/** What the next request is answered with: a `codemode` call, or a plain reply. */
let nextScript: string | null = null;

function chunk(delta: Record<string, unknown>, finish: string | null): string {
  return `data: ${JSON.stringify({
    id: "1",
    object: "chat.completion.chunk",
    created: 1,
    model: "test-model",
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`;
}

const server = http.createServer((req, res) => {
  req.on("data", () => {});
  req.on("end", () => {
    res.writeHead(200, { "content-type": "text/event-stream" });

    if (nextScript !== null) {
      const code = nextScript;
      nextScript = null;
      res.write(
        chunk(
          {
            tool_calls: [
              {
                index: 0,
                id: "call_1",
                type: "function",
                function: { name: "codemode", arguments: JSON.stringify({ code }) },
              },
            ],
          },
          null,
        ),
      );
      res.write(chunk({}, "tool_calls"));
      res.end("data: [DONE]\n\n");
      return;
    }

    res.write(chunk({ content: "done" }, null));
    res.write(chunk({}, "stop"));
    res.end("data: [DONE]\n\n");
  });
});

/** The files the fake `show_file` was asked to share. */
let shared: string[] = [];

const showFileTool = defineTool({
  name: "show_file",
  label: "Show File",
  description: "Send a file from the workspace to the user in the chat",
  exposure: "direct",
  parameters: Type.Object({ filePath: Type.String(), description: Type.Optional(Type.String()) }),
  execute: async (_toolCallId, params) => {
    shared.push(params.filePath);
    return {
      content: [{ type: "text" as const, text: `Shared file "${params.filePath}".` }],
      details: undefined,
    };
  },
});

/** A tool that only reports work, so its call belongs to the script and nowhere else. */
const runCommandTool = defineTool({
  name: "run_command",
  label: "Run Command",
  description: "Run a shell command",
  exposure: "direct",
  parameters: Type.Object({ command: Type.String() }),
  execute: async (_toolCallId, params) => ({
    content: [{ type: "text" as const, text: `ran ${params.command}` }],
    details: undefined,
  }),
});

let runtime: ModelRuntime;
let TEST_MODEL: NonNullable<ReturnType<ModelRuntime["getModel"]>>;

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(PORT, resolve));
  runtime = await ModelRuntime.create({ refreshOnCreate: false });
  runtime.registerProvider("mock", {
    baseUrl: `http://127.0.0.1:${PORT}/v1`,
    apiKey: "test-key",
    api: "openai-completions",
    models: [
      {
        id: "test-model",
        name: "test-model",
        api: "openai-completions",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128_000,
        maxTokens: 8192,
      },
    ],
  });
  TEST_MODEL = runtime.getModel("mock", "test-model")!;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  shared = [];
  nextScript = null;
  mockFindMany.mockResolvedValue([]);
});

interface RunResult {
  /** What `codemode` returned to the model: the script's own output. */
  result: string;
}

/** Run one prompt in a session built the way a chat builds one. */
async function runScript(code: string): Promise<RunResult> {
  // The loader a chat gets, session id included: that id is the key the
  // recorder and the session's tracker share.
  const resourceLoader = await createAgentResourceLoader({
    prompt: "You are a test.",
    cwd: process.cwd(),
    sessionId: SESSION_ID,
  });

  const { session } = await createAgentSession({
    sessionManager: SessionManager.inMemory(),
    settingsManager: SettingsManager.inMemory({ retry: { enabled: false } }),
    modelRuntime: runtime,
    noTools: "builtin",
    model: TEST_MODEL,
    customTools: [showFileTool, runCommandTool],
    resourceLoader,
    thinkingLevel: "off",
  });
  await startSessionExtensions(session);

  let scriptResult = "";
  const unsubscribe = session.subscribe((event) => {
    if (event.type === "tool_execution_end" && event.toolName === "codemode") {
      scriptResult = JSON.stringify(event.result);
    }
  });

  nextScript = code;
  try {
    await session.prompt("share the build");
  } finally {
    unsubscribe();
    session.dispose();
  }
  return { result: scriptResult };
}

describe("a file shared from a script, through the real session", () => {
  it("keeps the call Pi nested in the script, with its arguments", async () => {
    const { result } = await runScript(SCRIPT);

    // The script reached the tool and got its result back.
    expect(shared).toEqual(["out/build.zip"]);
    expect(result).toContain("Shared file");

    const [kept] = takeNestedCalls(SESSION_ID, "call_1");
    expect(kept).toMatchObject({
      id: "call_1/1",
      name: "show_file",
      args: { filePath: "out/build.zip", description: "the build" },
      isError: false,
    });
    expect(kept?.result).toContain("Shared file");
  });

  it("keeps nothing from a script that only did work", async () => {
    await runScript("console.log(await tools.run_command({ command: 'ls' }));");

    // The script reached a tool the user is not meant to see, so the transcript
    // keeps saying what the script did instead of listing every reach.
    expect(takeNestedCalls(SESSION_ID, "call_1")).toEqual([]);
  });

  it("keeps a shared file under the script that made the call, and only it", async () => {
    await runScript(SCRIPT);

    expect(takeNestedCalls(SESSION_ID, "call_2")).toEqual([]);
    expect(takeNestedCalls(SESSION_ID, "call_1").map((call) => call.id)).toEqual(["call_1/1"]);
  });
});
