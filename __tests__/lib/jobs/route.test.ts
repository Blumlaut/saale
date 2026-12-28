import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const { mockRequireJobOwner } = vi.hoisted(() => ({ mockRequireJobOwner: vi.fn() }));

vi.mock("@/lib/auth", () => ({ requireJobOwner: mockRequireJobOwner }));

import { withJobOwner } from "@/lib/jobs/route";

const request = () => new NextRequest("http://localhost/api/jobs/job-1");
const context = { params: Promise.resolve({ jobId: "job-1" }) };

beforeEach(() => {
  vi.clearAllMocks();
});

describe("withJobOwner", () => {
  it("hands the owned job and the caller to the handler", async () => {
    mockRequireJobOwner.mockResolvedValue({
      ok: true,
      userId: "user-1",
      job: { id: "job-1", type: "summarization" },
    });
    const route = withJobOwner(async ({ jobId, job, userId }) =>
      NextResponse.json({ jobId, job, userId }),
    );

    const response = await route(request(), context);

    await expect(response.json()).resolves.toEqual({
      jobId: "job-1",
      job: { id: "job-1", type: "summarization" },
      userId: "user-1",
    });
  });

  it("returns the refusal without running the handler", async () => {
    const denial = NextResponse.json({ error: "Not found" }, { status: 404 });
    mockRequireJobOwner.mockResolvedValue({ ok: false, response: denial });
    const handler = vi.fn();

    const response = await withJobOwner(handler)(request(), context);

    expect(response).toBe(denial);
    expect(handler).not.toHaveBeenCalled();
    expect(mockRequireJobOwner).toHaveBeenCalledWith("job-1");
  });
});
