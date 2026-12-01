// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

/**
 * The projects index.
 *
 * A row is a project of either kind: what it holds, where it lives and how much
 * is running in it. The project's own page is where the contents are.
 */

const mocks = vi.hoisted(() => ({
  fetchJson: vi.fn(),
  deleteJson: vi.fn(),
  patchJson: vi.fn(),
  postJson: vi.fn(),
}));

vi.mock("@/lib/http", () => ({
  fetchJson: mocks.fetchJson,
  deleteJson: mocks.deleteJson,
  patchJson: mocks.patchJson,
  postJson: mocks.postJson,
}));

const routerMock = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => routerMock }));

import { ProjectsIndex } from "@/components/coder/projects-index";

const NOW = new Date().toISOString();

function project(
  id: string,
  name: string,
  extra: { kind?: "code" | "docs"; chatCount?: number; lastActivityAt?: string | null } = {},
) {
  return {
    id,
    name,
    slug: name.toLowerCase().replace(/\s+/g, "-"),
    repoPath: `projects/${name.toLowerCase().replace(/\s+/g, "-")}`,
    defaultBranch: "main",
    kind: extra.kind ?? "code",
    chatMode: extra.kind === "docs" ? "repo" : "worktree",
    worktreeCount: 0,
    chatCount: extra.chatCount ?? 0,
    lastActivityAt: extra.lastActivityAt ?? null,
    chats: [],
  };
}

const PROJECTS = [
  project("p-1", "Saale Web", { kind: "code", chatCount: 4, lastActivityAt: NOW }),
  project("p-2", "2026 quarterly reviews", { kind: "docs", chatCount: 2, lastActivityAt: NOW }),
];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.fetchJson.mockResolvedValue({ projects: PROJECTS });
  mocks.deleteJson.mockResolvedValue({ ok: true });
});

describe("ProjectsIndex", () => {
  it("lists a project of either kind with what it holds and where it lives", async () => {
    render(<ProjectsIndex />);

    await screen.findByText("Saale Web");
    expect(screen.getByText("2026 quarterly reviews")).toBeInTheDocument();
    expect(screen.getByText("Code")).toBeInTheDocument();
    expect(screen.getByText("Documents")).toBeInTheDocument();
    expect(screen.getByText("projects/saale-web")).toBeInTheDocument();
    expect(screen.getByText("4 chats")).toBeInTheDocument();
    expect(screen.getByText("2 chats")).toBeInTheDocument();
  });

  it("opens a project from its row, whichever kind it is", async () => {
    render(<ProjectsIndex />);

    const code = await screen.findByRole("link", { name: "Saale Web" });
    expect(code).toHaveAttribute("href", "/dashboard/coder/p-1");
    expect(screen.getByRole("link", { name: "2026 quarterly reviews" })).toHaveAttribute(
      "href",
      "/dashboard/coder/p-2",
    );
  });

  it("says what a project is for when there is nothing in it yet", async () => {
    mocks.fetchJson.mockResolvedValue({ projects: [] });
    render(<ProjectsIndex />);

    expect(await screen.findByText("No projects yet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Create a project/ })).toBeInTheDocument();
  });

  it("deletes a project once the user has confirmed", async () => {
    render(<ProjectsIndex />);
    await screen.findByText("Saale Web");

    fireEvent.click(screen.getByRole("button", { name: "Actions for Saale Web" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Delete project/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^Delete/ }));

    await waitFor(() => expect(mocks.deleteJson).toHaveBeenCalledWith("/api/coder/projects/p-1"));
    // The list re-reads, so the row goes with the row that was deleted.
    await waitFor(() => expect(mocks.fetchJson).toHaveBeenCalledTimes(2));
  });

  it("says how many projects and chats the account holds", async () => {
    render(<ProjectsIndex />);

    expect(await screen.findByText("2 projects · 6 chats")).toBeInTheDocument();
  });
});
