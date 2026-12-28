import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockFindMany, mockFindUnique } = vi.hoisted(() => ({
  mockFindMany: vi.fn(),
  mockFindUnique: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    user: {
      findMany: (...args: unknown[]) => mockFindMany(...args),
      findUnique: (...args: unknown[]) => mockFindUnique(...args),
    },
  },
}));

import { chatParticipantById, effectiveSenderId, messageSenders } from "@/lib/chat/message-senders";

const OWNER = "owner-1";
const MEMBER = "member-1";

function user(id: string, name: string | null, username: string | null) {
  return { id, name, username, image: null };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("effectiveSenderId", () => {
  it("keeps an explicit sender", () => {
    expect(effectiveSenderId({ senderId: MEMBER }, OWNER, true)).toBe(MEMBER);
    expect(effectiveSenderId({ senderId: MEMBER }, OWNER, false)).toBe(MEMBER);
  });

  it("attributes a legacy null sender to the owner on a shared chat", () => {
    expect(effectiveSenderId({ senderId: null }, OWNER, true)).toBe(OWNER);
    expect(effectiveSenderId({ senderId: null }, OWNER, false)).toBeNull();
  });
});

describe("messageSenders", () => {
  it("maps each message to its sender and resolves the owner for legacy rows", async () => {
    mockFindMany.mockResolvedValue([user(OWNER, "Ada", null), user(MEMBER, null, "bob")]);

    const senders = await messageSenders(
      [
        { id: "m1", senderId: MEMBER },
        { id: "m2", senderId: null },
        { id: "m3", senderId: OWNER },
      ],
      { ownerId: OWNER, shared: true },
    );

    expect(mockFindMany).toHaveBeenCalledWith({
      where: { id: { in: [MEMBER, OWNER] } },
      select: { id: true, name: true, username: true, image: true },
    });
    expect(senders.get("m1")).toEqual({ id: MEMBER, name: "bob", image: null });
    expect(senders.get("m2")).toEqual({ id: OWNER, name: "Ada", image: null });
    expect(senders.get("m3")).toEqual({ id: OWNER, name: "Ada", image: null });
  });

  it("loads nothing when no message carries a sender outside a shared chat", async () => {
    const senders = await messageSenders([{ id: "m1", senderId: null }], {
      ownerId: OWNER,
      shared: false,
    });

    expect(senders.size).toBe(0);
    expect(mockFindMany).not.toHaveBeenCalled();
  });
});

describe("chatParticipantById", () => {
  it("falls back through username and the default display name", async () => {
    mockFindUnique.mockResolvedValueOnce(user(MEMBER, null, "bob"));
    expect(await chatParticipantById(MEMBER)).toEqual({ id: MEMBER, name: "bob", image: null });

    mockFindUnique.mockResolvedValueOnce(user(MEMBER, null, null));
    expect(await chatParticipantById(MEMBER)).toEqual({
      id: MEMBER,
      name: "Saale user",
      image: null,
    });
  });
});
