import { beforeEach, describe, expect, it, vi } from "vitest";

const mcpServer = vi.hoisted(() => ({
  findFirst: vi.fn(),
  findMany: vi.fn(),
  update: vi.fn(),
  deleteMany: vi.fn(),
}));
const store = vi.hoisted(() => ({ redis: new Map<string, string>() }));

vi.mock("@/lib/db", () => ({
  prisma: {
    mcpServer,
    sharedMcpServer: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      deleteMany: vi.fn(),
    },
  },
}));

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

vi.mock("@/lib/pi/agent-pool", () => ({
  evictUserSessions: vi.fn(async () => {}),
  evictAllSessions: vi.fn(async () => {}),
}));

vi.mock("@/lib/mcp/oauth", () => ({
  clearMcpOAuthCredential: vi.fn(async () => {}),
  clearMcpOAuthFlow: vi.fn(async () => {}),
  hasMcpOAuthCredential: vi.fn(async () => false),
}));

import { cacheMcpTools, readCachedMcpTools } from "@/lib/mcp/tool-cache";
import { deleteMcpServer, updateMcpServer, userMcpServers } from "@/lib/mcp/store";

const owner = userMcpServers("user-1");

const row = {
  id: "srv-1",
  name: "linear",
  transport: "http",
  url: "https://mcp.linear.app/mcp",
  command: null,
  cwd: null,
  env: null,
  description: "",
  encryptedToken: null,
  toolPolicy: "ask",
  enabled: true,
  chatEnabled: true,
  coderEnabled: true,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
};

/** A stored row that already answered with a tool list. */
async function serverWithCatalogue(overrides: Partial<typeof row> = {}) {
  mcpServer.findFirst.mockResolvedValue({ ...row, ...overrides });
  mcpServer.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    ...row,
    ...overrides,
    ...data,
  }));
  await cacheMcpTools(row.id, row.name, [{ name: "create_issue", description: null }]);
}

describe("MCP server updates", () => {
  beforeEach(() => {
    store.redis.clear();
    vi.clearAllMocks();
  });

  it("keeps the catalogue when a switch is the only change", async () => {
    await serverWithCatalogue();

    await updateMcpServer(owner, row.id, { enabled: false });

    expect(await readCachedMcpTools({ id: row.id, name: row.name })).not.toBeNull();
  });

  it("drops the catalogue when the server moves to another endpoint", async () => {
    await serverWithCatalogue();

    await updateMcpServer(owner, row.id, { url: "https://agents.stackoverflow.com/mcp" });

    expect(await readCachedMcpTools({ id: row.id, name: row.name })).toBeNull();
  });

  it("drops the catalogue when the server is renamed", async () => {
    await serverWithCatalogue();
    mcpServer.findMany.mockResolvedValue([]);

    await updateMcpServer(owner, row.id, { name: "stackoverflow" });

    expect(await readCachedMcpTools({ id: row.id, name: "stackoverflow" })).toBeNull();
  });

  it("drops the catalogue with the server", async () => {
    await serverWithCatalogue();
    mcpServer.deleteMany.mockResolvedValue({ count: 1 });

    expect(await deleteMcpServer(owner, row.id)).toBe(true);
    expect(await readCachedMcpTools({ id: row.id, name: row.name })).toBeNull();
  });
});
