import { beforeAll, describe, expect, it, vi } from "vitest";
import type { TranscriptContext, Usage } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import {
  DefaultResourceLoader,
  ModelRuntime,
  SettingsManager,
  SessionManager,
  createAgentSession,
  type ExtensionAPI,
  type ExtensionFactory,
  type ResourceLoader,
} from "@earendil-works/pi-coding-agent";
import { createSystemPromptLoader } from "@/lib/pi/processing-state";
import { createPromptStabilityExtension } from "@/lib/pi/prompt-stability";

vi.mock("@/lib/db", () => ({
  prisma: { adminSettings: { findUnique: vi.fn().mockResolvedValue(null) } },
}));

/**
 * What a prompt cache needs from a live session: every follow-up request must
 * repeat the previous one byte for byte and only append to it. A provider
 * caches on that prefix, so a prompt that is stable when built twice is only
 * half the story; the session has to send it unchanged too.
 *
 * Only the model is faked. Pi builds each request from its own transcript, so
 * the captured contexts are exactly what the provider would have received.
 */

const PROMPT = "You are a test assistant. Follow these rules.";

let runtime: ModelRuntime;
let model: NonNullable<ReturnType<ModelRuntime["getModel"]>>;
let faux: ReturnType<typeof fauxProvider>;

beforeAll(async () => {
  faux = fauxProvider({ models: [{ id: "faux-1", contextWindow: 128_000, maxTokens: 4096 }] });
  runtime = await ModelRuntime.create({ refreshOnCreate: false });
  runtime.registerNativeProvider(faux.provider);

  const resolved = runtime.getModel(faux.provider.id, "faux-1");
  if (!resolved) throw new Error("The faux provider did not land in the runtime");
  model = resolved;
});

interface Turns {
  /** What the provider was sent, one entry per request. */
  contexts: TranscriptContext[];
  /** What each answer cost, as the provider would have billed it. */
  usage: Usage[];
}

/** Run two prompts on a fresh session and hand back what the provider was sent. */
async function twoTurns(resourceLoader?: ResourceLoader): Promise<Turns> {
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

  const { session } = await createAgentSession({
    sessionManager: SessionManager.inMemory(),
    settingsManager: SettingsManager.inMemory(),
    modelRuntime: runtime,
    model,
    noTools: "builtin",
    customTools: [],
    resourceLoader: resourceLoader ?? (await createSystemPromptLoader(PROMPT, process.cwd())),
    thinkingLevel: "off",
  });

  try {
    await session.prompt("first question");
    await session.prompt("second question");
  } finally {
    session.dispose();
  }

  const usage = contexts.map((_, index) => {
    const answered = session.agent.state.messages.filter((message) => message.role === "assistant");
    const answer = answered[index];
    if (!answer) throw new Error(`The provider's answer ${index + 1} is not in the transcript`);
    return answer.usage;
  });

  return { contexts, usage };
}

/** A loader with the extensions a test needs, in the order they run. */
async function loaderWith(extensionFactories: ExtensionFactory[]): Promise<ResourceLoader> {
  const loader = new DefaultResourceLoader({
    cwd: process.cwd(),
    agentDir: "/tmp/saale-prompt-stability-test",
    settingsManager: SettingsManager.inMemory(),
    systemPrompt: PROMPT,
    extensionFactories,
    noExtensions: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    noSkills: true,
    appendSystemPrompt: [],
  });
  await loader.reload();
  return loader;
}

/** A section that describes live state, as Pi's codemode and MCP sections do. */
function liveSectionExtension(): ExtensionFactory {
  return (pi: ExtensionAPI) => {
    let prompts = 0;
    pi.on("before_agent_start", (event) => {
      prompts += 1;
      event.systemPromptOptions.sections.demo = `servers: ${prompts === 1 ? "connecting" : "connected"}`;
    });
  };
}

describe("the request a follow-up turn sends", () => {
  it("repeats the previous request and only appends to it", async () => {
    const { contexts } = await twoTurns();
    expect(contexts).toHaveLength(2);
    const [first, second] = contexts as [TranscriptContext, TranscriptContext];

    // The new turn carries the earlier transcript unchanged, which is what a
    // provider caches on. Anything rewritten here is a cache miss.
    expect(second.messages.slice(0, first.messages.length)).toEqual(first.messages);

    // The system prompt is the head of that prefix, so it must match exactly.
    expect(second.messages[0]).toEqual(first.messages[0]);

    // Exactly one user turn and one assistant reply were added.
    expect(second.messages).toHaveLength(first.messages.length + 2);
    expect(second.messages.at(-2)?.role).toBe("assistant");
    expect(second.messages.at(-1)?.role).toBe("user");
  });

  it("reads the whole first request from the provider's cache", async () => {
    const { usage } = await twoTurns();
    const [first, second] = usage as [Usage, Usage];

    // Every token of the first request is billed again if the prefix moved.
    expect(second.cacheRead).toBe(first.cacheRead + first.cacheWrite);
    expect(second.cacheWrite).toBeGreaterThan(0);
  });

  it("sends the prompt the loader was given, in its first message", async () => {
    const { contexts } = await twoTurns();
    expect(JSON.stringify(contexts[0]?.messages[0])).toContain(PROMPT);
  });
});

describe("a section that describes live state", () => {
  it("never reaches a later request once the first prompt is sent", async () => {
    const { contexts, usage } = await twoTurns(
      await loaderWith([liveSectionExtension(), createPromptStabilityExtension()]),
    );
    const [first, second] = contexts as [TranscriptContext, TranscriptContext];

    // The section said "connecting" on the first prompt, and the server was
    // connected by the second: the request still carries the first state.
    expect(JSON.stringify(first.messages[0])).toContain("servers: connecting");
    expect(JSON.stringify(second.messages[0])).toContain("servers: connecting");
    expect(JSON.stringify(second.messages)).not.toContain("servers: connected");

    // A changed section lands in the conversation as an extra system message
    // when nothing pins it, and every provider pays for that.
    expect(second.messages.filter((message) => message.role === "system")).toHaveLength(1);
    expect(second.messages.slice(0, first.messages.length)).toEqual(first.messages);

    const [firstUsage, secondUsage] = usage as [Usage, Usage];
    expect(secondUsage.cacheRead).toBe(firstUsage.cacheRead + firstUsage.cacheWrite);
  });

  it("is written into the conversation when no one pins it", async () => {
    // The control: the same session without the stability extension.
    const { contexts } = await twoTurns(await loaderWith([liveSectionExtension()]));
    const [first, second] = contexts as [TranscriptContext, TranscriptContext];

    expect(JSON.stringify(second.messages)).toContain("servers: connected");
    expect(second.messages.filter((message) => message.role === "system")).toHaveLength(2);
    expect(second.messages).toHaveLength(first.messages.length + 3);
  });
});
