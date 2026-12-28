// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { render, screen, waitFor } from "@testing-library/react";

/**
 * The panel beside a documents chat.
 *
 * It browses the project's folder, and the document the chat was started from
 * arrives open, because that is the document the user was reading when they
 * started it.
 */

const mocks = vi.hoisted(() => ({ fetchJson: vi.fn(), search: "doc=projects/one/q3-review.md" }));

vi.mock("@/lib/http", () => ({ fetchJson: mocks.fetchJson }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(mocks.search),
}));

import { ProjectDocsPanel } from "@/components/coder/project-docs-panel";

const ROOT = "/w/user-1";
const LISTING = {
  target: { id: "user", label: "files", root: ROOT, capabilities: {} },
  path: `${ROOT}/projects/one`,
  entries: [
    {
      name: "q3-review.md",
      path: `${ROOT}/projects/one/q3-review.md`,
      kind: "file",
      size: 850,
      modified: Date.now(),
      writable: true,
    },
  ],
  truncated: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.search = "doc=projects/one/q3-review.md";
  mocks.fetchJson.mockResolvedValue(LISTING);
  window.localStorage.clear();
});

describe("ProjectDocsPanel", () => {
  it("opens the document the chat was started from", async () => {
    render(<ProjectDocsPanel projectId="p-one" rootPath="projects/one" />);

    // The tab is named after the file, so the panel says what is beside the chat.
    expect(await screen.findByRole("tab", { name: "q3-review.md" })).toBeInTheDocument();
    expect(mocks.fetchJson).toHaveBeenCalledWith(
      `/api/files/list?target=${encodeURIComponent("project:p-one")}&path=${encodeURIComponent("projects/one")}`,
    );
  });

  it("opens on the folder when the chat carried no document", async () => {
    mocks.search = "";
    render(<ProjectDocsPanel projectId="p-one" rootPath="projects/one" />);

    expect(await screen.findByRole("tab", { name: "Files" })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("tab", { name: "q3-review.md" })).toBeNull());
  });
});
