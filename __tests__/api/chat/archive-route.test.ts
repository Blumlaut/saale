import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

/**
 * The archive endpoint, as the row menu and the fold call it.
 *
 * Same rules as a delete: one batch, a bound on it, junk refused before the
 * loop, and the signed-in user passed through, since that is what scopes every
 * id in the batch to its owner. Archiving is queued for the background runner,
 * so the answer names the chats it marked.
 */

const { mockRequireSession, mockQueueChatArchives, mockUnarchiveChats } = vi.hoisted(() => ({
  mockRequireSession: vi.fn(),
  mockQueueChatArchives: vi.fn(),
  mockUnarchiveChats: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ requireSession: mockRequireSession }));
vi.mock("@/lib/chat/archive-runner", () => ({ queueChatArchives: mockQueueChatArchives }));
vi.mock("@/lib/chat/archive", () => ({ unarchiveChats: mockUnarchiveChats }));

import { POST } from "@/app/api/chat/sessions/archive/route";

const USER_ID = "archive-route-user";

function archiveRequest(body: unknown) {
  return POST(
    new NextRequest("http://localhost/api/chat/sessions/archive", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

describe("POST /api/chat/sessions/archive", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireSession.mockResolvedValue({ ok: true, user: { id: USER_ID } });
    mockQueueChatArchives.mockResolvedValue({ queued: [], failed: [] });
    mockUnarchiveChats.mockResolvedValue({ archived: [], failed: [] });
  });

  it("queues one chat as a list of one", async () => {
    mockQueueChatArchives.mockResolvedValue({ queued: ["chat-1"], failed: [] });

    const res = await archiveRequest({ ids: ["chat-1"], archived: true });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ archived: ["chat-1"], failed: [] });
    expect(mockQueueChatArchives).toHaveBeenCalledWith(USER_ID, ["chat-1"], false);
  });

  it("unarchives when asked the other way", async () => {
    mockUnarchiveChats.mockResolvedValue({ archived: ["chat-1"], failed: [] });

    const res = await archiveRequest({ ids: ["chat-1"], archived: false });

    expect(await res.json()).toEqual({ archived: ["chat-1"], failed: [] });
    expect(mockUnarchiveChats).toHaveBeenCalledWith(USER_ID, ["chat-1"]);
    expect(mockQueueChatArchives).not.toHaveBeenCalled();
  });

  it("passes force through so a settled checkout can go", async () => {
    await archiveRequest({ ids: ["chat-1"], archived: true, force: true });

    expect(mockQueueChatArchives).toHaveBeenCalledWith(USER_ID, ["chat-1"], true);
  });

  it("reports the chats that stayed instead of failing the batch", async () => {
    mockQueueChatArchives.mockResolvedValue({
      queued: ["chat-1"],
      failed: [{ sessionId: "chat-2", error: "The branch has commits", code: "worktree-kept" }],
    });

    const res = await archiveRequest({ ids: ["chat-1", "chat-2"], archived: true });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      archived: ["chat-1"],
      failed: [{ sessionId: "chat-2", error: "The branch has commits", code: "worktree-kept" }],
    });
  });

  it("refuses when there is no session", async () => {
    mockRequireSession.mockResolvedValue({
      ok: false,
      response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await archiveRequest({ ids: ["chat-1"], archived: true });

    expect(res.status).toBe(401);
    expect(mockQueueChatArchives).not.toHaveBeenCalled();
  });

  it.each([
    ["an empty list", { ids: [], archived: true }],
    ["a missing list", { archived: true }],
    ["a non-array", { ids: "chat-1", archived: true }],
    ["an empty id", { ids: [""], archived: true }],
    ["a missing direction", { ids: ["chat-1"] }],
  ])("rejects %s before touching the database", async (_label, body) => {
    const res = await archiveRequest(body);

    expect(res.status).toBe(400);
    expect(mockQueueChatArchives).not.toHaveBeenCalled();
    expect(mockUnarchiveChats).not.toHaveBeenCalled();
  });

  it("rejects a batch beyond the cap", async () => {
    const res = await archiveRequest({
      ids: Array.from({ length: 101 }, (_, index) => `chat-${index}`),
      archived: true,
    });

    expect(res.status).toBe(400);
    expect(mockQueueChatArchives).not.toHaveBeenCalled();
  });

  it("answers 400 for a body that is not JSON", async () => {
    const res = await archiveRequest("not json");

    expect(res.status).toBe(400);
    expect(mockQueueChatArchives).not.toHaveBeenCalled();
  });
});
