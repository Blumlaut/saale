/**
 * A chat's prompt while its MCP servers are connecting.
 *
 * The prompt is the head of every request, and the MCP extension lists a server
 * whose tools have not arrived as connecting. That text changes the moment the
 * tools do, so a session that sent it once reprocessed the whole conversation on
 * its next turn. What is pinned here is that the session waits for the servers
 * before its first prompt, and that a rebuilt session sends the same head again.
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { TranscriptContext } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
  ModelRuntime,
  SessionManager,
  createAgentSession,
  type ResourceLoader,
} from "@earendil-works/pi-coding-agent";
import { createAgentResourceLoader, startSessionExtensions } from "@/lib/pi/processing-state";
import { startFakeMcpServer, type FakeMcpServer } from "../../helpers/fake-mcp-server";

vi.mock("@/lib/db", () => ({
  prisma: {
    mcpServer: { findMany: vi.fn() },
    sharedMcpServer: { findMany: vi.fn(async () => []) },
    mcpOAuthCredential: { findUnique: vi.fn(async () => null) },
    adminSettings: { findUnique: vi.fn(async () => null) },
  },
}));

vi.mock("@/lib/permissions/check", () => ({ hasFeature: vi.fn(async () => true) }));

import { prisma } from "@/lib/db";

const USER_ID = "user-1";
const SESSION_ID = "chat-1";
const TIMEOUT_MS = 60_000;

let fake: FakeMcpServer;
let uploadsDir: string;
let modelRuntime: ModelRuntime;
let faux: ReturnType<typeof fauxProvider>;
let model: NonNullable<ReturnType<ModelRuntime["getModel"]>>;

beforeAll(async () => {
  uploadsDir = await mkdtemp(join(tmpdir(), "saale-prompt-stability-"));
  process.env.UPLOADS_DIR = uploadsDir;

  // The tool list arrives late, so the server is still connecting when the
  // session hands over its prompt.
  fake = await startFakeMcpServer({
    tools: [{ name: "HassTurnOn", description: "Turn something on" }],
    toolsDelayMs: 150,
  });

  vi.mocked(prisma.mcpServer.findMany).mockResolvedValue([
    {
      id: "srv-1",
      userId: USER_ID,
      name: "fakehome",
      transport: "http",
      url: fake.url,
      command: null,
      cwd: null,
      env: null,
      description: "Test house controls",
      encryptedToken: null,
      toolPolicy: "ask",
      enabled: true,
      chatEnabled: true,
      coderEnabled: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ] as never);

  faux = fauxProvider({ models: [{ id: "faux-1", contextWindow: 128_000, maxTokens: 4096 }] });
  modelRuntime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
  });
  modelRuntime.registerNativeProvider(faux.provider);
  const resolved = modelRuntime.getModel(faux.provider.id, "faux-1");
  if (!resolved) throw new Error("The faux provider did not land in the runtime");
  model = resolved;
});

afterAll(async () => {
  await fake.close();
  await rm(uploadsDir, { recursive: true, force: true });
});

/** The loader a chat builds: Saale's own, with the user's MCP server behind it. */
async function chatLoader(): Promise<ResourceLoader> {
  return createAgentResourceLoader({
    prompt: "You are Saale.",
    cwd: process.cwd(),
    interactive: {
      userId: USER_ID,
      sessionId: SESSION_ID,
      toolPolicies: null,
      mcpScope: "chat",
      emitApprovalRequest: () => {},
    },
  });
}

/** One chat's session over an existing (or fresh) transcript directory. */
async function openSession(dir: string, resourceLoader: ResourceLoader) {
  const sessionManager = SessionManager.continueRecent(dir, dir);
  const { session } = await createAgentSession({
    sessionManager,
    modelRuntime,
    model,
    noTools: "builtin",
    customTools: [],
    resourceLoader,
    thinkingLevel: "off",
  });
  await startSessionExtensions(session);
  return session;
}

describe("a chat whose MCP server is still connecting", () => {
  it(
    "waits for the tool list before the first prompt and keeps it there",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "saale-stability-chat-"));
      const contexts: TranscriptContext[] = [];
      faux.setResponses([
        (context) => {
          contexts.push(structuredClone(context));
          return fauxAssistantMessage("the first answer");
        },
        (context) => {
          contexts.push(structuredClone(context));
          return fauxAssistantMessage("the second answer");
        },
      ]);

      const session = await openSession(dir, await chatLoader());
      try {
        // The session waited for the server: its tools are registered before
        // anything is sent to the model.
        expect(session.getCallableToolNames()).toContain("mcp__fakehome__HassTurnOn");

        await session.prompt("first question");
        await session.prompt("second question");
      } finally {
        session.dispose();
      }
      await rm(dir, { recursive: true, force: true });

      const [first, second] = contexts as [TranscriptContext, TranscriptContext];
      const firstHead = JSON.stringify(first.messages[0]);
      const secondHead = JSON.stringify(second.messages[0]);

      // The namespace is named, and nothing says it is still connecting.
      expect(firstHead).toContain("mcp__fakehome");
      expect(firstHead).not.toContain("connecting");
      expect(secondHead).toBe(firstHead);

      // The follow-up copies the first request and appends the new turn.
      expect(second.messages.slice(0, first.messages.length)).toEqual(first.messages);
      expect(second.messages.filter((message) => message.role === "system")).toHaveLength(1);
    },
    TIMEOUT_MS,
  );

  it(
    "sends the same head after the chat's session was rebuilt",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "saale-stability-rebuild-"));
      const contexts: TranscriptContext[] = [];
      faux.setResponses([
        (context) => {
          contexts.push(structuredClone(context));
          return fauxAssistantMessage("the first answer");
        },
        (context) => {
          contexts.push(structuredClone(context));
          return fauxAssistantMessage("the second answer");
        },
      ]);

      const first = await openSession(dir, await chatLoader());
      try {
        await first.prompt("first question");
      } finally {
        first.dispose();
      }

      const rebuilt = await openSession(dir, await chatLoader());
      try {
        expect(rebuilt.getCallableToolNames()).toContain("mcp__fakehome__HassTurnOn");
        await rebuilt.prompt("second question");
      } finally {
        rebuilt.dispose();
      }
      await rm(dir, { recursive: true, force: true });

      const [before, after] = contexts as [TranscriptContext, TranscriptContext];
      const rebuiltHead = JSON.stringify(after.messages[0]);
      expect(rebuiltHead).toContain("mcp__fakehome");
      expect(rebuiltHead).not.toContain("connecting");
      expect(rebuiltHead).toBe(JSON.stringify(before.messages[0]));
      expect(after.messages.slice(0, before.messages.length)).toEqual(before.messages);
      expect(after.messages.filter((message) => message.role === "system")).toHaveLength(1);
    },
    TIMEOUT_MS,
  );
});
