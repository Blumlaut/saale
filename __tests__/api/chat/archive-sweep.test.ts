import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// The worker secret is read at call time, so it must be set before the request.
process.env.WORKER_API_KEY = "test-worker-secret";

/**
 * The daily chat archive sweep, as the worker calls it.
 *
 * The one rule here is the key: this sweep deletes chats, so a request without
 * it must never reach the pass.
 */

const { mockSweep } = vi.hoisted(() => ({ mockSweep: vi.fn() }));

vi.mock("@/lib/chat/archive-sweep", () => ({ sweepChatArchive: mockSweep }));

import { POST } from "@/app/api/chat/archive-sweep/route";

function makeRequest(key = "test-worker-secret") {
  return new NextRequest("http://localhost/api/chat/archive-sweep", {
    method: "POST",
    headers: { "x-worker-key": key },
  });
}

describe("POST /api/chat/archive-sweep", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSweep.mockResolvedValue({ archived: 2, kept: 1, purged: 0 });
  });

  it("refuses a request without the worker key", async () => {
    const response = await POST(makeRequest(""));

    expect(response.status).toBe(401);
    expect(mockSweep).not.toHaveBeenCalled();
  });

  it("refuses a request with the wrong key", async () => {
    const response = await POST(makeRequest("not-the-key"));

    expect(response.status).toBe(401);
    expect(mockSweep).not.toHaveBeenCalled();
  });

  it("reports what the pass did", async () => {
    const response = await POST(makeRequest());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, archived: 2, kept: 1, purged: 0 });
  });

  it("answers 500 with the reason when the pass throws", async () => {
    mockSweep.mockRejectedValue(new Error("database is down"));

    const response = await POST(makeRequest());

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "database is down" });
  });
});
