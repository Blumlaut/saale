import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchRawFile } from "@/lib/files/urls";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fetchRawFile", () => {
  it("reads the versioned URL without a cache and hands back the response", async () => {
    const fetchMock = vi.fn(async () => new Response("bytes", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await fetchRawFile("user", "/notes.md", { version: 3 });

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/files/raw?${new URLSearchParams({ target: "user", path: "/notes.md", v: "3" }).toString()}`,
      expect.objectContaining({ cache: "no-store" }),
    );
  });

  it("throws the sentence the server refused with", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: "report.pdf is too large to preview." }), {
            status: 413,
          }),
      ),
    );

    await expect(fetchRawFile("user", "/report.pdf")).rejects.toThrow(
      "report.pdf is too large to preview.",
    );
  });

  it("falls back to the status when the refusal has no sentence", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("upstream fell over", { status: 500 })),
    );

    await expect(fetchRawFile("user", "/notes.md")).rejects.toThrow(
      "Could not open this file (500).",
    );
  });
});
