import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/** The chat's prompt picker: shared and project prompts, never the owner's private ones. */

const { mockPicker, context } = vi.hoisted(() => ({
  mockPicker: vi.fn(),
  context: {
    isOwner: true,
  },
}));

vi.mock("@/lib/chat/route", () => ({
  withChatSessionAccess: (handler: (value: Record<string, unknown>) => Promise<Response>) => () =>
    handler({
      request: new NextRequest("http://localhost/api/chat/sessions/s1/prompts"),
      params: {},
      sessionId: "s1",
      userId: "owner-1",
      viewerId: context.isOwner ? "owner-1" : "member-1",
      session: { id: "s1", projectId: "project-1" },
      isOwner: context.isOwner,
      canManage: context.isOwner,
    }),
}));

vi.mock("@/lib/prompts/chat", () => ({ promptPickerItemsForChat: mockPicker }));

import { GET } from "@/app/api/chat/sessions/[sessionId]/prompts/route";

beforeEach(() => {
  vi.clearAllMocks();
  context.isOwner = true;
  mockPicker.mockResolvedValue([]);
});

describe("GET /api/chat/sessions/[sessionId]/prompts", () => {
  it("includes the owner's personal prompts for the owner", async () => {
    await GET(new NextRequest("http://localhost/api/chat/sessions/s1/prompts"), {
      params: Promise.resolve({ sessionId: "s1" }),
    });

    expect(mockPicker).toHaveBeenCalledWith("owner-1", expect.objectContaining({ id: "s1" }), {
      includePersonal: true,
    });
  });

  it("offers shared and project prompts to a member without the owner's personal ones", async () => {
    context.isOwner = false;

    await GET(new NextRequest("http://localhost/api/chat/sessions/s1/prompts"), {
      params: Promise.resolve({ sessionId: "s1" }),
    });

    expect(mockPicker).toHaveBeenCalledWith("owner-1", expect.objectContaining({ id: "s1" }), {
      includePersonal: false,
    });
  });
});
