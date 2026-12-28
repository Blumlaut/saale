import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const { mockRequireSession, mockMcpServerFindFirst } = vi.hoisted(() => ({
  mockRequireSession: vi.fn(),
  mockMcpServerFindFirst: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  requireSession: mockRequireSession,
}));

vi.mock("@/lib/db", () => ({
  prisma: { mcpServer: { findFirst: mockMcpServerFindFirst } },
}));

import { withOwnedMcpServer } from "@/lib/mcp/route";

function request() {
  return new NextRequest("http://localhost/api/mcp/servers/srv-1/oauth");
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ ok: true, user: { id: "user-1" } });
});

describe("withOwnedMcpServer", () => {
  it("hands the owned server, the caller and the path params to the handler", async () => {
    const server = { id: "srv-1", userId: "user-1", name: "linear" };
    mockMcpServerFindFirst.mockResolvedValue(server);
    const route = withOwnedMcpServer<{ serverId: string }>(
      async ({ server, serverId, userId, params }) =>
        NextResponse.json({ server, serverId, userId, params }),
    );

    const response = await route(request(), { params: Promise.resolve({ serverId: "srv-1" }) });

    await expect(response.json()).resolves.toEqual({
      server,
      serverId: "srv-1",
      userId: "user-1",
      params: { serverId: "srv-1" },
    });
    expect(mockMcpServerFindFirst).toHaveBeenCalledWith({
      where: { id: "srv-1", userId: "user-1" },
    });
  });

  it("404s for a server the caller does not own", async () => {
    mockMcpServerFindFirst.mockResolvedValue(null);
    const handler = vi.fn();

    const route = withOwnedMcpServer(handler);
    const response = await route(request(), { params: Promise.resolve({ serverId: "srv-1" }) });

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: "Not found" });
    expect(handler).not.toHaveBeenCalled();
  });

  it("401s for a caller with no session", async () => {
    const denial = NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    mockRequireSession.mockResolvedValue({ ok: false, response: denial });
    const handler = vi.fn();

    const route = withOwnedMcpServer(handler);
    const response = await route(request(), { params: Promise.resolve({ serverId: "srv-1" }) });

    expect(response).toBe(denial);
    expect(mockMcpServerFindFirst).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });
});
