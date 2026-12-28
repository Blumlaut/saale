import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const mockRequireSession = vi.fn();
const mockFindFirst = vi.fn();

vi.mock("@/lib/auth", () => ({
  requireSession: (...args: unknown[]) => mockRequireSession(...args),
}));

vi.mock("@/lib/db", () => ({
  prisma: { mcpServer: { findFirst: (...args: unknown[]) => mockFindFirst(...args) } },
}));

import { mcpSignInFailureResponse, requireOwnedMcpServer } from "@/lib/mcp/route-response";

const USER_ID = "user-1";

describe("requireOwnedMcpServer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("answers 401 without a session", async () => {
    mockRequireSession.mockResolvedValue({
      ok: false,
      response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const owned = await requireOwnedMcpServer("srv-1");

    expect(owned.ok).toBe(false);
    if (!owned.ok) expect(owned.response.status).toBe(401);
    expect(mockFindFirst).not.toHaveBeenCalled();
  });

  it("answers 404 for a server the caller does not own", async () => {
    mockRequireSession.mockResolvedValue({ ok: true, user: { id: USER_ID } });
    mockFindFirst.mockResolvedValue(null);

    const owned = await requireOwnedMcpServer("srv-x");

    expect(owned.ok).toBe(false);
    if (!owned.ok) {
      expect(owned.response.status).toBe(404);
      expect(await owned.response.json()).toEqual({ error: "Not found" });
    }
    expect(mockFindFirst).toHaveBeenCalledWith({ where: { id: "srv-x", userId: USER_ID } });
  });

  it("returns the server with the caller's id", async () => {
    mockRequireSession.mockResolvedValue({ ok: true, user: { id: USER_ID } });
    mockFindFirst.mockResolvedValue({ id: "srv-1", userId: USER_ID });

    const owned = await requireOwnedMcpServer("srv-1");

    expect(owned).toMatchObject({ ok: true, userId: USER_ID, server: { id: "srv-1" } });
  });
});

describe("mcpSignInFailureResponse", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("logs the step and answers with the problem the user has to fix", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const err = new Error("discovery failed");

    const response = mcpSignInFailureResponse(err, "start the MCP OAuth sign-in for server srv-1");

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "discovery failed" });
    expect(log).toHaveBeenCalledWith(
      "Failed to start the MCP OAuth sign-in for server srv-1:",
      err,
    );
  });
});
