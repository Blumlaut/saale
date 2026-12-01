import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const appendToFolder = vi.fn();
const deleteMessage = vi.fn();

vi.mock("@/lib/email/imap", () => ({
  appendToFolder: (...args: unknown[]) => appendToFolder(...args),
  deleteMessage: (...args: unknown[]) => deleteMessage(...args),
}));

const replyHeadersFor = vi.fn();

vi.mock("@/lib/email/threading", () => ({
  replyHeadersFor: (...args: unknown[]) => replyHeadersFor(...args),
}));

const sendMailForAccount = vi.fn();
vi.mock("@/lib/email/send-mail", () => ({
  sendMailForAccount: (...args: unknown[]) => sendMailForAccount(...args),
}));

vi.mock("@/lib/crypto", () => ({ decrypt: () => "the-password" }));

vi.mock("@/lib/contacts/contacts", () => ({
  learnContactsFromSend: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    emailAccount: { findFirst: vi.fn() },
    emailMessage: {
      findFirst: vi.fn(),
      upsert: vi.fn(),
      delete: vi.fn(),
    },
  },
}));

import { prisma } from "@/lib/db";
import {
  deleteDraft,
  DraftNotSendableError,
  readDraft,
  saveDraft,
  sendDraft,
} from "@/lib/email/drafts";

const DRAFTS = { folder: "Entwürfe", uid: "17" };

const account = { id: "acc-1", email: "me@example.com" };

const input = {
  accountId: "acc-1",
  to: ["alice@example.com"],
  cc: ["bob@example.com"],
  bcc: ["secret@example.com"],
  subject: "Lunch?",
  body: "How about noon.",
};

/** The row a save writes, as the create side of the upsert takes it. */
function savedRow() {
  const call = vi.mocked(prisma.emailMessage.upsert).mock.calls[0]![0] as unknown as {
    create: Record<string, unknown>;
    update: Record<string, unknown>;
  };
  return call;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.emailAccount.findFirst).mockResolvedValue(account as never);
  vi.mocked(prisma.emailMessage.findFirst).mockResolvedValue(null as never);
  vi.mocked(prisma.emailMessage.upsert).mockImplementation((async (args: {
    create: Record<string, unknown>;
  }) => ({
    id: args.create.id,
    folder: args.create.folder,
    subject: args.create.subject,
  })) as never);
  vi.mocked(prisma.emailMessage.delete).mockResolvedValue({} as never);
  appendToFolder.mockResolvedValue(DRAFTS);
  deleteMessage.mockResolvedValue(undefined);
  replyHeadersFor.mockResolvedValue(null);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("saveDraft", () => {
  it("appends the draft to the resolved Drafts folder and stores its row", async () => {
    const saved = await saveDraft({ userId: "user-1", input });

    expect(prisma.emailAccount.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "acc-1", userId: "user-1" } }),
    );
    expect(appendToFolder).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: "acc-1",
        date: expect.any(Date),
        specialUse: "\\Drafts",
        flags: ["\\Draft"],
      }),
    );

    const { create } = savedRow();
    expect(create).toMatchObject({
      accountId: "acc-1",
      folder: "Entwürfe",
      uid: "17",
      fromEmail: "me@example.com",
      to: "alice@example.com",
      cc: "bob@example.com",
      subject: "Lunch?",
      bodyText: "How about noon.",
      bodyPreview: "How about noon.",
      isRead: true,
      draftMeta: { bcc: ["secret@example.com"], inReplyTo: null },
    });
    expect(saved).toEqual({ id: expect.any(String), folder: "Entwürfe", subject: "Lunch?" });
  });

  it("keeps the blind recipients on the rendered message", async () => {
    await saveDraft({ userId: "user-1", input });

    const raw = appendToFolder.mock.calls[0]![0].raw as Buffer;
    expect(raw.toString("utf8")).toContain("Bcc: secret@example.com");
  });

  it("replaces the copy the previous save left in Drafts", async () => {
    vi.mocked(prisma.emailMessage.findFirst).mockResolvedValue({
      id: "draft-1",
      accountId: "acc-1",
      folder: "Entwürfe",
      uid: "9",
    } as never);

    const saved = await saveDraft({ userId: "user-1", input: { ...input, id: "draft-1" } });

    expect(deleteMessage).toHaveBeenCalledWith("acc-1", "Entwürfe", "9");
    const call = vi.mocked(prisma.emailMessage.upsert).mock.calls[0]![0] as unknown as {
      where: { id: string };
      create: Record<string, unknown>;
    };
    expect(call.where).toEqual({ id: "draft-1" });
    expect(saved.id).toBe("draft-1");
  });

  it("writes the new copy before it drops the one it replaces", async () => {
    vi.mocked(prisma.emailMessage.findFirst).mockResolvedValue({
      id: "draft-1",
      accountId: "acc-1",
      folder: "Entwürfe",
      uid: "9",
    } as never);

    await saveDraft({ userId: "user-1", input: { ...input, id: "draft-1" } });

    expect(appendToFolder.mock.invocationCallOrder[0]).toBeLessThan(
      deleteMessage.mock.invocationCallOrder[0]!,
    );
  });

  it("keeps the old draft when the server refuses the new copy", async () => {
    vi.mocked(prisma.emailMessage.findFirst).mockResolvedValue({
      id: "draft-1",
      accountId: "acc-1",
      folder: "Entwürfe",
      uid: "9",
    } as never);
    appendToFolder.mockRejectedValue(new Error("mailbox full"));

    await expect(
      saveDraft({ userId: "user-1", input: { ...input, id: "draft-1" } }),
    ).rejects.toThrow("mailbox full");
    expect(deleteMessage).not.toHaveBeenCalled();
  });

  it("refuses an id that belongs to no draft of the caller's", async () => {
    await expect(
      saveDraft({ userId: "user-1", input: { ...input, id: "somebody-elses" } }),
    ).rejects.toThrow("Draft somebody-elses not found");
    expect(appendToFolder).not.toHaveBeenCalled();
    expect(prisma.emailMessage.upsert).not.toHaveBeenCalled();
  });

  it("saves the new copy even when the old one cannot be removed", async () => {
    vi.mocked(prisma.emailMessage.findFirst).mockResolvedValue({
      id: "draft-1",
      accountId: "acc-1",
      folder: "Entwürfe",
      uid: "9",
    } as never);
    deleteMessage.mockRejectedValueOnce(new Error("connection lost"));

    const saved = await saveDraft({ userId: "user-1", input: { ...input, id: "draft-1" } });

    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining("Could not remove the copy"),
      expect.any(Error),
    );
    expect(saved.id).toBe("draft-1");
  });

  it("carries the thread headers when the draft answers a message", async () => {
    replyHeadersFor.mockResolvedValue({
      inReplyTo: "<parent@example.com>",
      references: "<root@example.com> <parent@example.com>",
    });

    await saveDraft({
      userId: "user-1",
      input: { ...input, inReplyTo: "msg-1" },
    });

    expect(replyHeadersFor).toHaveBeenCalledWith({ userId: "user-1", messageId: "msg-1" });
    const raw = appendToFolder.mock.calls[0]![0].raw as Buffer;
    expect(raw.toString("utf8")).toContain("In-Reply-To: <parent@example.com>");
    expect(savedRow().create).toMatchObject({
      references: "<root@example.com> <parent@example.com>",
      draftMeta: { inReplyTo: "msg-1" },
    });
  });

  it("saves without thread headers when the answered message has no Message-ID", async () => {
    await saveDraft({ userId: "user-1", input: { ...input, inReplyTo: "msg-1" } });

    expect(savedRow().create).toMatchObject({
      references: null,
      draftMeta: { inReplyTo: "msg-1" },
    });
  });

  it("records a placeholder UID when the server names none", async () => {
    appendToFolder.mockResolvedValue({ folder: "Drafts", uid: null });

    const saved = await saveDraft({ userId: "user-1", input });

    expect(savedRow().create.uid).toBe(`draft:${saved.id}`);
  });

  it("hands the failure to the caller when the server refused the copy", async () => {
    appendToFolder.mockRejectedValue(new Error("No Drafts folder found on the mail server"));

    await expect(saveDraft({ userId: "user-1", input })).rejects.toThrow(
      "No Drafts folder found on the mail server",
    );
    expect(prisma.emailMessage.upsert).not.toHaveBeenCalled();
  });

  it("refuses an account that is not the caller's", async () => {
    vi.mocked(prisma.emailAccount.findFirst).mockResolvedValue(null as never);

    await expect(saveDraft({ userId: "user-1", input })).rejects.toThrow(
      "Email account acc-1 not found",
    );
    expect(appendToFolder).not.toHaveBeenCalled();
  });
});

describe("readDraft", () => {
  it("round-trips the blind recipients and the thread out of draftMeta", async () => {
    vi.mocked(prisma.emailMessage.findFirst).mockResolvedValue({
      id: "draft-1",
      accountId: "acc-1",
      to: "alice@example.com, carol@example.com",
      cc: "bob@example.com",
      subject: "Lunch?",
      bodyText: "How about noon.",
      bodyPreview: "How about noon.",
      draftMeta: {
        bcc: ["secret@example.com"],
        inReplyTo: "msg-1",
      },
    } as never);

    const draft = await readDraft({ userId: "user-1", draftId: "draft-1" });

    expect(prisma.emailMessage.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "draft-1", account: { userId: "user-1" } } }),
    );
    expect(draft).toEqual({
      id: "draft-1",
      accountId: "acc-1",
      to: ["alice@example.com", "carol@example.com"],
      cc: ["bob@example.com"],
      bcc: ["secret@example.com"],
      subject: "Lunch?",
      body: "How about noon.",
      inReplyTo: "msg-1",
    });
  });

  it("answers an empty composer for a row written before draftMeta existed", async () => {
    vi.mocked(prisma.emailMessage.findFirst).mockResolvedValue({
      id: "draft-1",
      accountId: "acc-1",
      to: "",
      cc: null,
      subject: "Hi",
      bodyText: null,
      bodyPreview: "Hi there",
      draftMeta: null,
    } as never);

    const draft = await readDraft({ userId: "user-1", draftId: "draft-1" });

    expect(draft).toMatchObject({ to: [], cc: [], bcc: [], body: "Hi there", inReplyTo: null });
  });

  it("answers null for a draft that is not the caller's", async () => {
    expect(await readDraft({ userId: "user-1", draftId: "draft-9" })).toBeNull();
  });
});

describe("deleteDraft", () => {
  it("removes the server copy and then the row", async () => {
    vi.mocked(prisma.emailMessage.findFirst).mockResolvedValue({
      id: "draft-1",
      accountId: "acc-1",
      folder: "Entwürfe",
      uid: "9",
    } as never);

    expect(await deleteDraft({ userId: "user-1", draftId: "draft-1" })).toEqual({ deleted: true });
    expect(deleteMessage).toHaveBeenCalledWith("acc-1", "Entwürfe", "9");
    expect(prisma.emailMessage.delete).toHaveBeenCalledWith({
      where: { id: "draft-1", accountId: "acc-1" },
    });
  });

  it("still deletes the row when the server no longer has the copy", async () => {
    vi.mocked(prisma.emailMessage.findFirst).mockResolvedValue({
      id: "draft-1",
      accountId: "acc-1",
      folder: "Entwürfe",
      uid: "9",
    } as never);
    deleteMessage.mockRejectedValueOnce(new Error("Mailbox doesn't exist"));

    expect(await deleteDraft({ userId: "user-1", draftId: "draft-1" })).toEqual({ deleted: true });
    expect(console.warn).toHaveBeenCalled();
    expect(prisma.emailMessage.delete).toHaveBeenCalled();
  });

  it("answers false for a draft that is not the caller's", async () => {
    expect(await deleteDraft({ userId: "user-1", draftId: "draft-9" })).toEqual({
      deleted: false,
    });
    expect(prisma.emailMessage.delete).not.toHaveBeenCalled();
  });
});

describe("sendDraft", () => {
  /** The row a draft sits in, as the sender reads it. */
  function draftRow(overrides: Record<string, unknown> = {}) {
    return {
      id: "draft-1",
      accountId: "acc-1",
      to: "alice@example.com, bob@example.com",
      cc: "carol@example.com",
      subject: "Lunch?",
      bodyText: "How about noon.",
      bodyPreview: "How about noon.",
      draftMeta: { bcc: ["secret@example.com"], inReplyTo: "msg-1" },
      account: {
        id: "acc-1",
        email: "me@example.com",
        smtpHost: "smtp.example.com",
        smtpPort: 465,
        smtpSecure: true,
        encryptedPassword: "sealed",
      },
      ...overrides,
    };
  }

  beforeEach(() => {
    sendMailForAccount.mockResolvedValue({ messageId: "<sent@example.com>", sentFolder: "Sent" });
    replyHeadersFor.mockResolvedValue({
      inReplyTo: "<original@example.com>",
      references: "<original@example.com>",
    });
    vi.mocked(prisma.emailMessage.findFirst).mockResolvedValue(draftRow() as never);
    vi.mocked(prisma.emailMessage.delete).mockResolvedValue({} as never);
  });

  it("sends the draft as it stands and clears it from Drafts", async () => {
    const result = await sendDraft({ userId: "user-1", draftId: "draft-1" });

    expect(sendMailForAccount).toHaveBeenCalledWith({
      account: draftRow().account,
      password: "the-password",
      to: ["alice@example.com", "bob@example.com"],
      cc: ["carol@example.com"],
      bcc: ["secret@example.com"],
      subject: "Lunch?",
      body: "How about noon.",
      inReplyTo: "<original@example.com>",
      references: "<original@example.com>",
    });
    expect(prisma.emailMessage.delete).toHaveBeenCalledWith({
      where: { id: "draft-1", accountId: "acc-1" },
    });
    expect(result).toEqual({ sent: true, sentFolder: "Sent" });
  });

  it("refuses a draft that names nobody", async () => {
    vi.mocked(prisma.emailMessage.findFirst).mockResolvedValue(
      draftRow({ to: "", cc: null, draftMeta: { bcc: [], inReplyTo: null } }) as never,
    );

    await expect(sendDraft({ userId: "user-1", draftId: "draft-1" })).rejects.toBeInstanceOf(
      DraftNotSendableError,
    );
    expect(sendMailForAccount).not.toHaveBeenCalled();
    // The draft is still there to fix.
    expect(prisma.emailMessage.delete).not.toHaveBeenCalled();
  });

  it("answers null for a draft that is not the caller's", async () => {
    vi.mocked(prisma.emailMessage.findFirst).mockResolvedValue(null as never);

    expect(await sendDraft({ userId: "user-1", draftId: "draft-9" })).toBeNull();
    expect(sendMailForAccount).not.toHaveBeenCalled();
  });
});
