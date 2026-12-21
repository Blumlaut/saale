import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockFetchJson } = vi.hoisted(() => ({ mockFetchJson: vi.fn() }));
vi.mock("@/lib/http", () => ({ fetchJson: mockFetchJson }));

import { fetchModelList, invalidateModelLists } from "@/lib/model-list-cache";

const URL = "/api/providers/models";

/** A promise the test settles by hand. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.clearAllMocks();
  invalidateModelLists();
});

describe("model list cache", () => {
  it("serves one request to every picker asking at once", async () => {
    const gate = deferred<{ models: Record<string, never[]> }>();
    mockFetchJson.mockReturnValue(gate.promise);

    const first = fetchModelList(URL);
    const second = fetchModelList(URL);

    expect(mockFetchJson).toHaveBeenCalledTimes(1);

    const value = { models: {} };
    gate.resolve(value);

    await expect(first).resolves.toBe(value);
    await expect(second).resolves.toBe(value);
  });

  it("serves the fetched list to a picker asking later", async () => {
    mockFetchJson.mockResolvedValue({ models: {} });

    await fetchModelList(URL);
    await fetchModelList(URL);

    expect(mockFetchJson).toHaveBeenCalledTimes(1);
  });

  it("asks the server again once the list has gone stale", async () => {
    vi.useFakeTimers();
    try {
      mockFetchJson.mockResolvedValue({ models: {} });

      await fetchModelList(URL);
      vi.setSystemTime(Date.now() + 30_001);
      await fetchModelList(URL);

      expect(mockFetchJson).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a request that was in flight when the list was invalidated out of the cache", async () => {
    const stale = deferred<{ models: string }>();
    mockFetchJson.mockReturnValueOnce(stale.promise).mockResolvedValue({ models: "fresh" });

    const before = fetchModelList(URL);
    invalidateModelLists();
    const after = fetchModelList(URL);

    // The ask made after the invalidate is its own, not a shared stale one.
    expect(mockFetchJson).toHaveBeenCalledTimes(2);

    stale.resolve({ models: "stale" });
    await expect(before).resolves.toEqual({ models: "stale" });
    await expect(after).resolves.toEqual({ models: "fresh" });

    // The stale answer never filled the cache; the fresh one did.
    await expect(fetchModelList(URL)).resolves.toEqual({ models: "fresh" });
    expect(mockFetchJson).toHaveBeenCalledTimes(2);
  });

  it("asks again after a failed fetch", async () => {
    mockFetchJson.mockRejectedValueOnce(new Error("down")).mockResolvedValue({ models: {} });

    await expect(fetchModelList(URL)).rejects.toThrow("down");
    await expect(fetchModelList(URL)).resolves.toEqual({ models: {} });

    expect(mockFetchJson).toHaveBeenCalledTimes(2);
  });
});
