import { beforeEach, describe, expect, it, vi } from "vitest";

const prisma = vi.hoisted(() => ({
  chatRun: { findFirst: vi.fn() },
  chatMessage: { findFirst: vi.fn() },
  chatSession: { findFirst: vi.fn() },
}));
vi.mock("@/lib/db", () => ({ prisma }));

import { resolveGithubChatActor } from "@/lib/chat/prompt-author";

const OWNER = "owner-1";
const SESSION = "chat-1";

beforeEach(() => {
  vi.clearAllMocks();
  prisma.chatSession.findFirst.mockResolvedValue({ parentSessionId: null });
});

describe("resolveGithubChatActor", () => {
  it("uses the sender of the message that started the run", async () => {
    prisma.chatRun.findFirst.mockResolvedValue({ messageId: "msg-member" });
    prisma.chatMessage.findFirst.mockResolvedValue({ role: "user", senderId: "member-1" });

    expect(await resolveGithubChatActor(SESSION, OWNER)).toBe("member-1");
    expect(prisma.chatRun.findFirst).toHaveBeenCalledWith({
      where: { sessionId: SESSION, userId: OWNER },
      select: { messageId: true },
    });
  });

  it("uses the project owner for a run with no human sender", async () => {
    prisma.chatRun.findFirst.mockResolvedValue({ messageId: "msg-watcher" });
    prisma.chatMessage.findFirst.mockResolvedValue({ role: "user", senderId: null });

    expect(await resolveGithubChatActor(SESSION, OWNER)).toBe(OWNER);
  });

  it("uses the project owner when there is no run record", async () => {
    prisma.chatRun.findFirst.mockResolvedValue(null);

    expect(await resolveGithubChatActor(SESSION, OWNER)).toBe(OWNER);
    expect(prisma.chatMessage.findFirst).not.toHaveBeenCalled();
  });

  it("follows a subagent to the human sender of its parent run", async () => {
    prisma.chatRun.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ messageId: "msg-member" });
    prisma.chatSession.findFirst
      .mockResolvedValueOnce({ parentSessionId: "parent-chat" })
      .mockResolvedValueOnce({ parentSessionId: null });
    prisma.chatMessage.findFirst.mockResolvedValue({ role: "user", senderId: "member-1" });

    expect(await resolveGithubChatActor("child-chat", OWNER)).toBe("member-1");
  });

  it("ignores a system message a chat_respond posted", async () => {
    prisma.chatRun.findFirst.mockResolvedValue({ messageId: "msg-system" });
    prisma.chatMessage.findFirst.mockResolvedValue({ role: "system", senderId: "member-1" });

    expect(await resolveGithubChatActor(SESSION, OWNER)).toBe(OWNER);
  });
});
