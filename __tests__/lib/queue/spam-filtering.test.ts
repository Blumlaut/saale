import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const runEmailAiJob = vi.fn();
vi.mock("@/lib/queue/jobs/email-ai", () => ({
  runEmailAiJob: (...args: unknown[]) => runEmailAiJob(...args),
}));

const fileMessage = vi.fn();
vi.mock("@/lib/email/file-message", () => ({
  fileMessage: (...args: unknown[]) => fileMessage(...args),
}));

vi.mock("@/lib/email/imap", () => ({ deleteMessage: vi.fn() }));

vi.mock("@/lib/db", () => ({
  prisma: {
    emailAccount: { findFirst: vi.fn() },
    emailMessage: { findFirst: vi.fn(), update: vi.fn() },
  },
}));

import { prisma } from "@/lib/db";
import { handler } from "@/lib/queue/jobs/spam-filtering";

const spamRow = {
  id: "msg-1",
  subject: "You won",
  fromEmail: "prize@example.com",
  bodyPreview: "claim your prize",
  bodyText: null,
  uid: 7,
  folder: "INBOX",
  accountId: "acc-1",
};

/** Run the job over one message the model scored as spam. */
async function runOverSpam(): Promise<{ movedToSpam: number; flagged: number }> {
  runEmailAiJob.mockImplementation(
    async (options: {
      apply: (row: typeof spamRow, entry: { id: string; spamScore: number }) => Promise<void>;
    }) => {
      const results = [{ id: spamRow.id, spamScore: 0.97 }];
      for (const result of results) await options.apply(spamRow, result);
      return { batch: [spamRow], accountIds: ["acc-1"], results, applied: results.length };
    },
  );

  const answer = JSON.parse(
    await handler({
      config: { spamThreshold: 0.85, spamAction: "move_to_spam" },
      userId: "user-1",
    }),
  );
  return answer;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.emailMessage.update).mockResolvedValue({
    accountId: "acc-1",
    uid: "7",
    folder: "INBOX",
  } as never);
  fileMessage.mockResolvedValue({ moved: true });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("spam filtering job", () => {
  it("moves spam into the junk folder the account actually has", async () => {
    vi.mocked(prisma.emailAccount.findFirst).mockResolvedValue({
      specialFolders: { "\\Junk": "Spamverdacht" },
      cachedFolders: ["Spamverdacht", "Sent"],
    } as never);

    const answer = await runOverSpam();

    // The account is read with its owner, and the score and tag are written.
    expect(prisma.emailAccount.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "acc-1", userId: "user-1" } }),
    );
    expect(vi.mocked(prisma.emailMessage.update).mock.calls[0]![0].data).toMatchObject({
      spamScore: 0.97,
      tags: { push: "filtered" },
    });
    expect(fileMessage).toHaveBeenCalledWith({
      message: { id: "msg-1", accountId: "acc-1", uid: "7", folder: "INBOX" },
      destination: "Spamverdacht",
    });
    expect(answer).toMatchObject({ flagged: 1, movedToSpam: 1 });
  });

  it("does not make a folder the junk folder for being called Spam", async () => {
    vi.mocked(prisma.emailAccount.findFirst).mockResolvedValue({
      specialFolders: {},
      cachedFolders: ["INBOX/Spam", "Archive"],
    } as never);

    const answer = await runOverSpam();

    // A role comes from the server's flag, never from a folder's name.
    expect(fileMessage).not.toHaveBeenCalled();
    expect(answer).toMatchObject({ flagged: 1, movedToSpam: 0 });
  });

  it("keeps the score and tag when the account has no junk folder", async () => {
    vi.mocked(prisma.emailAccount.findFirst).mockResolvedValue({
      specialFolders: { "\\Junk": null },
      cachedFolders: ["INBOX", "Archive"],
    } as never);

    const answer = await runOverSpam();

    expect(fileMessage).not.toHaveBeenCalled();
    expect(vi.mocked(prisma.emailMessage.update).mock.calls[0]![0].data).toMatchObject({
      spamScore: 0.97,
      tags: { push: "filtered" },
    });
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("has no junk folder"));
    expect(answer).toMatchObject({ flagged: 1, movedToSpam: 0 });
  });

  it("counts only a move the server made", async () => {
    vi.mocked(prisma.emailAccount.findFirst).mockResolvedValue({
      specialFolders: { "\\Junk": "Junk" },
      cachedFolders: ["Junk"],
    } as never);
    fileMessage.mockResolvedValue({ moved: false });

    const answer = await runOverSpam();

    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining("did not move message msg-1"),
    );
    expect(answer.movedToSpam).toBe(0);
  });
});
