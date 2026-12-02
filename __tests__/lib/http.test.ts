import { afterEach, describe, expect, it, vi } from "vitest";

import { fetchJson, type FetchError } from "@/lib/http";

function stubFetch(text: string, status = 200) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(text === "" ? null : text, { status })),
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("fetchJson", () => {
  it("parses a JSON body", async () => {
    stubFetch('{"ok":true}');
    await expect(fetchJson<{ ok: boolean }>("/api/x")).resolves.toEqual({ ok: true });
  });

  it("resolves to undefined on an empty body", async () => {
    stubFetch("", 204);
    await expect(fetchJson("/api/x")).resolves.toBeUndefined();
  });

  it("throws with the API error message", async () => {
    stubFetch('{"error":"no such project"}', 404);
    await expect(fetchJson("/api/x")).rejects.toThrow("no such project");
  });

  it("keeps the code and status of a refused request", async () => {
    stubFetch('{"error":"stale","code":"stale"}', 400);
    const err = await fetchJson("/api/x").catch((e) => e);
    expect((err as FetchError).status).toBe(400);
    expect((err as FetchError).code).toBe("stale");
  });

  it("throws with the status when the error body is unreadable", async () => {
    stubFetch("not json", 500);
    await expect(fetchJson("/api/x")).rejects.toThrow("500");
  });
});
