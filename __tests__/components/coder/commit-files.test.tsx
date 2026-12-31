// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { useCommitFiles } from "@/components/coder/commit-files";

const files = [{ path: "src/a.ts", originalPath: null, status: "M", added: 2, deleted: 1 }];

function stubFetch() {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({}),
    text: async () => JSON.stringify({ files }),
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("useCommitFiles", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("fetches once and serves the cached list on reopen", async () => {
    const fetchMock = stubFetch();
    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) => useCommitFiles("session-1", "sha-cache", enabled),
      { initialProps: { enabled: false } },
    );

    expect(fetchMock).not.toHaveBeenCalled();

    rerender({ enabled: true });
    await waitFor(() => expect(result.current.files).toEqual(files));
    expect(result.current.loading).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    rerender({ enabled: false });
    rerender({ enabled: true });
    expect(result.current.loading).toBe(false);
    expect(result.current.files).toEqual(files);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("shows the error state when the fetch fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 500,
        json: async () => ({ error: "git said no" }),
        text: async () => "",
      }),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});

    const { result } = renderHook(() => useCommitFiles("session-2", "sha-broken"));

    await waitFor(() => expect(result.current.error).toBe("git said no"));
    expect(result.current.files).toBeNull();
    expect(result.current.loading).toBe(false);
  });
});
