// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ fetchJson: vi.fn(), postJson: vi.fn() }));
vi.mock("@/lib/http", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/http")>()),
  fetchJson: mocks.fetchJson,
  postJson: mocks.postJson,
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock("@/lib/files/upload-client", () => ({ uploadFile: vi.fn() }));

import { useFileBrowser } from "@/components/files/use-file-browser";

const TARGET = "project:p1";
const ROOT = "/home/owner1";
const DIR = `${ROOT}/projects/shared`;

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  mocks.fetchJson.mockResolvedValue({
    target: {
      id: TARGET,
      label: "Shared",
      root: ROOT,
      capabilities: {
        upload: true,
        createFile: true,
        createDirectory: true,
        rename: true,
        remove: true,
      },
    },
    path: DIR,
    entries: [],
    truncated: false,
  });
  mocks.postJson.mockResolvedValue({});
});

describe("useFileBrowser target", () => {
  it("sends the shared project target on every mutation", async () => {
    const { result } = renderHook(() => useFileBrowser({ target: TARGET }));
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await result.current.createFolder("notes");
      await result.current.createFile("readme.md");
      await result.current.rename(
        {
          name: "old.md",
          path: `${DIR}/old.md`,
          kind: "file",
          size: 1,
          modified: 1,
          writable: true,
        },
        "new.md",
      );
      await result.current.remove([
        {
          name: "gone.md",
          path: `${DIR}/gone.md`,
          kind: "file",
          size: 1,
          modified: 1,
          writable: true,
        },
      ]);
    });

    const urls = mocks.postJson.mock.calls.map((call) => String(call[0]));
    expect(urls).toHaveLength(4);
    for (const url of urls) {
      expect(url).toContain(`target=${encodeURIComponent(TARGET)}`);
    }
    expect(urls.map((url) => url.split("?")[0])).toEqual([
      "/api/files/mkdir",
      "/api/files/create",
      "/api/files/rename",
      "/api/files/delete",
    ]);
  });
});
