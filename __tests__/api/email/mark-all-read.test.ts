import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

vi.mock("@/lib/auth", () => ({
  requireSession: vi.fn(),
  sanitizeError: (err: unknown) => (err instanceof Error ? err.message : String(err)),
}));

const resolveRolePaths = vi.fn();

vi.mock("@/lib/email/mailboxes", () => ({
  resolveRolePaths: (...args: unknown[]) => resolveRolePaths(...args),
}));

const syncMessageFlags = vi.fn();

vi.mock("@/lib/email/imap", () => ({
  syncMessageFlags: (...args: unknown[]) => syncMessageFlags(...args),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    emailMessage: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
    },
  },
}));

import * as auth from "@/lib/auth";
import { prisma } from "@/lib/db";
import { PATCH } from "@/app/api/email/messages/mark-all-read/route";

function request(query: string): NextRequest {
  return new NextRequest(`http://saale.local/api/email/messages/mark-all-read?${query}`, {
    method: "PATCH",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(auth.requireSession).mockResolvedValue({
    ok: true,
    user: { id: "user-1", email: "me@example.com" },
  } as never);
  resolveRolePaths.mockResolvedValue([{ accountId: "acc-1", path: "INBOX" }]);
  vi.mocked(prisma.emailMessage.findMany).mockResolvedValue([] as never);
  vi.mocked(prisma.emailMessage.updateMany).mockResolvedValue({ count: 3 } as never);
  syncMessageFlags.mockResolvedValue(undefined);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("PATCH /api/email/messages/mark-all-read", () => {
  it("marks the mailbox's unread mail read for the session's own account", async () => {
    const response = await PATCH(request("mailbox=inbox"));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ updated: 3 });

    const where = vi.mocked(prisma.emailMessage.updateMany).mock.calls[0]![0].where;
    expect(where).toMatchObject({
      account: { userId: "user-1" },
      isRead: false,
      OR: [{ accountId: "acc-1", folder: "INBOX" }],
    });
  });

  it("takes the folder from the query and keeps it inside the caller's accounts", async () => {
    vi.mocked(prisma.emailMessage.updateMany).mockResolvedValue({ count: 1 } as never);

    await PATCH(request("accountId=acc-1&folder=INBOX/Pinned&tag=invoice"));

    const where = vi.mocked(prisma.emailMessage.updateMany).mock.calls[0]![0].where;
    expect(where).toMatchObject({
      account: { userId: "user-1" },
      accountId: "acc-1",
      tags: { has: "invoice" },
      OR: [{ accountId: "acc-1", folder: "INBOX/Pinned" }],
    });
  });

  it("pushes at most a page of read flags back to the server", async () => {
    vi.mocked(prisma.emailMessage.findMany).mockResolvedValue(
      Array.from({ length: 100 }, (_, index) => ({
        accountId: "acc-1",
        folder: "INBOX",
        uid: String(index + 1),
      })) as never,
    );

    await PATCH(request("mailbox=inbox"));
    await vi.waitFor(() => expect(syncMessageFlags).toHaveBeenCalledTimes(100));

    expect(vi.mocked(prisma.emailMessage.findMany).mock.calls[0]![0]).toMatchObject({
      take: 100,
      orderBy: { date: "desc" },
    });
    expect(syncMessageFlags).toHaveBeenCalledWith("acc-1", "INBOX", "1", { isRead: true });
  });

  it("answers an unknown mailbox instead of guessing one", async () => {
    const response = await PATCH(request("mailbox=spamish"));

    expect(response.status).toBe(400);
    expect(prisma.emailMessage.updateMany).not.toHaveBeenCalled();
  });

  it("updates nothing when no account has the mailbox", async () => {
    resolveRolePaths.mockResolvedValue([]);

    const response = await PATCH(request("mailbox=drafts"));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ updated: 0 });
    expect(prisma.emailMessage.updateMany).not.toHaveBeenCalled();
  });

  it("returns 401 when not authenticated", async () => {
    vi.mocked(auth.requireSession).mockResolvedValue({
      ok: false,
      response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const response = await PATCH(request("mailbox=inbox"));

    expect(response.status).toBe(401);
    expect(prisma.emailMessage.updateMany).not.toHaveBeenCalled();
  });
});
