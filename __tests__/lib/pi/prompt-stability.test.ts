import { describe, expect, it, vi } from "vitest";
import type {
  BeforeAgentStartEvent,
  ExtensionAPI,
  PendingNamespace,
} from "@earendil-works/pi-coding-agent";
import {
  PROMPT_SETTLE_TIMEOUT_MS,
  createPromptStabilityExtension,
} from "@/lib/pi/prompt-stability";

/**
 * The sections a session's prompt carries, and what happens to them when the
 * live state behind a section moves on between two prompts.
 */

type Handler = (event: never) => unknown;

interface Harness {
  /** Fire `session_start`, as `bindExtensions` does. */
  start: () => Promise<void>;
  /** Fire `before_agent_start` and read the sections the request would carry. */
  prompt: (sections: Record<string, string>) => Promise<Record<string, string>>;
}

function harness(pending: PendingNamespace[], settleTimeoutMs = PROMPT_SETTLE_TIMEOUT_MS): Harness {
  const handlers = new Map<string, Handler[]>();
  const api = {
    on: (event: string, handler: Handler) => {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
      return () => {};
    },
    getPendingNamespaces: () => pending,
  } as unknown as ExtensionAPI;
  createPromptStabilityExtension({ settleTimeoutMs })(api);

  const fire = async (event: string, payload: unknown): Promise<void> => {
    for (const handler of handlers.get(event) ?? []) await handler(payload as never);
  };

  return {
    start: () => fire("session_start", { type: "session_start" }),
    prompt: async (sections) => {
      const event = {
        type: "before_agent_start",
        systemPromptOptions: { sections },
      } as unknown as BeforeAgentStartEvent;
      await fire("before_agent_start", event);
      return event.systemPromptOptions.sections;
    },
  };
}

function namespace(name: string, ready: Promise<void>): PendingNamespace {
  return { namespace: { name }, ready };
}

describe("waiting for connecting tool namespaces", () => {
  it("holds the session until a connecting namespace reports its tools", async () => {
    let connected = false;
    const ready = new Promise<void>((resolve) => {
      setTimeout(() => {
        connected = true;
        resolve();
      }, 10);
    });

    await harness([namespace("mcp__docs", ready)]).start();
    expect(connected).toBe(true);
  });

  it("starts at once when nothing is connecting", async () => {
    await expect(harness([]).start()).resolves.toBeUndefined();
  });

  it("starts when a server's connection failed", async () => {
    const failed = Promise.reject(new Error("needs a sign-in"));
    await expect(harness([namespace("mcp__docs", failed)]).start()).resolves.toBeUndefined();
  });

  it("gives up on a hanging server and names it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const hanging = new Promise<void>(() => {});

    const started = Date.now();
    await harness([namespace("mcp__docs", hanging)], 20).start();

    expect(Date.now() - started).toBeLessThan(1000);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("mcp__docs"));
    warn.mockRestore();
  });
});

describe("the prompt a follow-up turn sends", () => {
  it("carries the first prompt's sections when a live one changed", async () => {
    const session = harness([]);
    const first = await session.prompt({ preamble: "You are Saale.", codemode: "no servers" });
    expect(first.codemode).toBe("no servers");

    // The MCP server connected after the first prompt and rewrote the section.
    const second = await session.prompt({
      preamble: "You are Saale.",
      codemode: "mcp__docs: docs",
    });
    expect(second.codemode).toBe("no servers");
  });

  it("drops a section that appeared after the first prompt", async () => {
    const session = harness([]);
    await session.prompt({ preamble: "You are Saale." });

    const second = await session.prompt({
      preamble: "You are Saale.",
      mcp_servers: "docs: failed",
    });
    expect(second).toEqual({ preamble: "You are Saale." });
  });

  it("keeps a section the first prompt carried when a later one drops it", async () => {
    const session = harness([]);
    await session.prompt({ preamble: "You are Saale.", mcp_servers: "docs: failed" });

    const second = await session.prompt({ preamble: "You are Saale." });
    expect(second.mcp_servers).toBe("docs: failed");
  });
});
