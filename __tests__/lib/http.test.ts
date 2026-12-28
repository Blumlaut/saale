import { afterEach, describe, expect, it, vi } from "vitest";

import { deleteJson, fetchJson, patchJson, postJson, putJson, type FetchError } from "@/lib/http";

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

/** The request a write helper handed to `fetch`. */
async function sentRequest(call: () => Promise<unknown>) {
  const fetchMock = vi.fn(
    async (_url: string, _init?: RequestInit) => new Response('{"ok":true}', { status: 200 }),
  );
  vi.stubGlobal("fetch", fetchMock);
  await call();
  return fetchMock.mock.calls[0]?.[1];
}

describe("write helpers", () => {
  it("sends each method with a JSON body and its content type", async () => {
    for (const [method, send] of [
      ["POST", postJson],
      ["PATCH", patchJson],
      ["PUT", putJson],
    ] as const) {
      const init = await sentRequest(() => send("/api/x", { name: "ada" }));
      expect(init?.method).toBe(method);
      expect(init?.body).toBe('{"name":"ada"}');
      expect(init?.headers).toMatchObject({ "Content-Type": "application/json" });
    }
  });

  it("keeps the request options the caller passed", async () => {
    const controller = new AbortController();
    const init = await sentRequest(() =>
      postJson("/api/x", {}, { signal: controller.signal, headers: { "x-trace": "1" } }),
    );
    expect(init?.signal).toBe(controller.signal);
    expect(init?.headers).toMatchObject({ "x-trace": "1" });
  });

  it("deletes without a body when none is given, and with one when it is", async () => {
    const bare = await sentRequest(() => deleteJson("/api/x/1"));
    expect(bare?.method).toBe("DELETE");
    expect(bare?.body).toBeUndefined();

    const withBody = await sentRequest(() => deleteJson("/api/x/1", { reason: "stale" }));
    expect(withBody?.body).toBe('{"reason":"stale"}');
  });
});
