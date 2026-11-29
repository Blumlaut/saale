import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    emailMessage: { findFirst: vi.fn() },
  },
}));

vi.mock("@/lib/email/imap", () => ({
  fetchMessageBody: vi.fn(),
}));

import { prisma } from "@/lib/db";
import { fetchMessageBody } from "@/lib/email/imap";
import { replyHeadersFor } from "@/lib/email/threading";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockFindFirst = vi.mocked(prisma.emailMessage.findFirst as any);
const mockFetchBody = vi.mocked(fetchMessageBody);

describe("replyHeadersFor", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("answers in the thread the original message belongs to", async () => {
    mockFindFirst.mockResolvedValue({
      id: "msg-1",
      messageId: "<orig@example.com>",
      references: "<root@example.com>",
    });

    const headers = await replyHeadersFor({ userId: "user-1", messageId: "msg-1" });

    expect(headers).toEqual({
      inReplyTo: "<orig@example.com>",
      references: "<root@example.com> <orig@example.com>",
    });
    expect(mockFetchBody).not.toHaveBeenCalled();
  });

  it("starts the chain with the original when it carries no references", async () => {
    mockFindFirst.mockResolvedValue({
      id: "msg-1",
      messageId: "<orig@example.com>",
      references: null,
      attachments: [],
    });

    const headers = await replyHeadersFor({ userId: "user-1", messageId: "msg-1" });

    expect(headers?.references).toBe("<orig@example.com>");
  });

  it("reads the headers of a message whose body was never fetched", async () => {
    mockFindFirst.mockResolvedValue({ id: "msg-1", messageId: null, references: null });
    mockFetchBody.mockResolvedValue({
      bodyPreview: "hi",
      bodyHtml: null,
      bodyText: "hi",
      cc: null,
      messageId: "<orig@example.com>",
      references: null,
      attachments: [],
    });

    const headers = await replyHeadersFor({ userId: "user-1", messageId: "msg-1" });

    expect(mockFetchBody).toHaveBeenCalledWith("msg-1");
    expect(headers?.inReplyTo).toBe("<orig@example.com>");
  });

  it("returns null for a message the user does not own", async () => {
    mockFindFirst.mockResolvedValue(null);

    const headers = await replyHeadersFor({ userId: "user-1", messageId: "msg-9" });

    expect(headers).toBeNull();
    expect(mockFindFirst).toHaveBeenCalledWith({
      where: { id: "msg-9", account: { userId: "user-1" } },
      select: expect.anything(),
    });
  });

  it("returns null when fetching the body cannot produce a Message-ID", async () => {
    mockFindFirst.mockResolvedValue({ id: "msg-1", messageId: null, references: null });
    mockFetchBody.mockResolvedValue(null);

    expect(await replyHeadersFor({ userId: "user-1", messageId: "msg-1" })).toBeNull();
  });
});
