import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({ redis: new Map<string, string>() }));

vi.mock("@/lib/redis", () => ({
  getRedis: () => ({
    set: vi.fn(async (key: string, value: string) => {
      store.redis.set(key, value);
      return "OK";
    }),
    get: vi.fn(async (key: string) => store.redis.get(key) ?? null),
    del: vi.fn(async (key: string) => (store.redis.delete(key) ? 1 : 0)),
  }),
}));

import { cacheMcpTools, clearCachedMcpTools, readCachedMcpTools } from "@/lib/mcp/tool-cache";

describe("MCP tool cache", () => {
  beforeEach(() => store.redis.clear());

  it("keeps the names the model calls a server's tools by", async () => {
    await cacheMcpTools("srv-1", "home assistant", [
      { name: "HassTurnOn", description: "Turn something on" },
      { name: "turn-off", description: null },
    ]);

    expect(await readCachedMcpTools({ id: "srv-1", name: "home assistant" })).toEqual([
      {
        name: "mcp__home_assistant__HassTurnOn",
        label: "HassTurnOn",
        description: "Turn something on",
      },
      { name: "mcp__home_assistant__turn_off", label: "turn-off", description: null },
    ]);
  });

  it("reports a server that has not answered yet", async () => {
    expect(await readCachedMcpTools({ id: "srv-unknown", name: "unknown" })).toBeNull();
  });

  it("drops a list named after another server", async () => {
    await cacheMcpTools("srv-1", "yfinance", [{ name: "get_stock_info", description: null }]);

    // The row was pointed elsewhere since, so the kept names are not its own.
    expect(await readCachedMcpTools({ id: "srv-1", name: "stackoverflow" })).toBeNull();
  });

  it("forgets a catalogue when the server it described is gone", async () => {
    await cacheMcpTools("srv-1", "linear", [{ name: "create_issue", description: null }]);

    await clearCachedMcpTools("srv-1");

    expect(await readCachedMcpTools({ id: "srv-1", name: "linear" })).toBeNull();
  });
});
