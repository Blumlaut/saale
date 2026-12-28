import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const { mockRequireTaskOwner } = vi.hoisted(() => ({ mockRequireTaskOwner: vi.fn() }));

vi.mock("@/lib/auth", () => ({ requireTaskOwner: mockRequireTaskOwner }));

import { withTaskOwner } from "@/lib/tasks/route";

const request = () => new NextRequest("http://localhost/api/tasks/t-1");
const context = { params: Promise.resolve({ id: "t-1" }) };

beforeEach(() => {
  vi.clearAllMocks();
});

describe("withTaskOwner", () => {
  it("hands the owned task and the caller to the handler", async () => {
    mockRequireTaskOwner.mockResolvedValue({
      ok: true,
      userId: "user-1",
      task: { id: "t-1", title: "Post the letter" },
    });
    const route = withTaskOwner(async ({ id, task, userId }) =>
      NextResponse.json({ id, task, userId }),
    );

    const response = await route(request(), context);

    await expect(response.json()).resolves.toEqual({
      id: "t-1",
      task: { id: "t-1", title: "Post the letter" },
      userId: "user-1",
    });
  });

  it("returns the refusal without running the handler", async () => {
    const denial = NextResponse.json({ error: "Task not found" }, { status: 404 });
    mockRequireTaskOwner.mockResolvedValue({ ok: false, response: denial });
    const handler = vi.fn();

    const response = await withTaskOwner(handler)(request(), context);

    expect(response).toBe(denial);
    expect(handler).not.toHaveBeenCalled();
    expect(mockRequireTaskOwner).toHaveBeenCalledWith("t-1");
  });
});
