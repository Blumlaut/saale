import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireAccountOwner = vi.hoisted(() => vi.fn());

vi.mock("@/lib/auth", () => ({
  requireAccountOwner: mockRequireAccountOwner,
}));

import { withAccountOwner } from "@/lib/email/route";

function request() {
  return new NextRequest("http://localhost/api/email/accounts/acc-1");
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("withAccountOwner", () => {
  it("hands the owned account and the path params to the handler", async () => {
    const account = { id: "acc-1", userId: "user-1", email: "me@example.com" };
    mockRequireAccountOwner.mockResolvedValue({ ok: true, account });
    const route = withAccountOwner<{ accountId: string }>(async ({ account, accountId, params }) =>
      NextResponse.json({ account, accountId, params }),
    );

    const response = await route(request(), { params: Promise.resolve({ accountId: "acc-1" }) });

    await expect(response.json()).resolves.toEqual({
      account,
      accountId: "acc-1",
      params: { accountId: "acc-1" },
    });
  });

  it("returns the auth refusal without running the handler", async () => {
    const denial = NextResponse.json({ error: "Not found" }, { status: 404 });
    mockRequireAccountOwner.mockResolvedValue({ ok: false, response: denial });
    const handler = vi.fn();

    const route = withAccountOwner(handler);
    const response = await route(request(), { params: Promise.resolve({ accountId: "acc-1" }) });

    expect(response).toBe(denial);
    expect(handler).not.toHaveBeenCalled();
  });
});
