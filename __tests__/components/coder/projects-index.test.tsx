// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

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

/**
 * jsdom has no DragEvent, so the drag is dispatched as a plain event with a
 * dataTransfer attached — the same way a browser emits it.
 */
function dispatchDrag(target: Element, type: string) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", {
    value: { setData: vi.fn(), effectAllowed: "", effect: "" },
  });
  act(() => {
    target.dispatchEvent(event);
  });
}

const routerMock = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => routerMock }));

import { ProjectsIndex } from "@/components/coder/projects-index";

const NOW = new Date().toISOString();

function project(
  id: string,
  name: string,
  extra: {
    kind?: "code" | "docs";
    chatCount?: number;
    lastActivityAt?: string | null;
    unreadChatCount?: number;
    isGenerating?: boolean;
  } = {},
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
    unreadChatCount: extra.unreadChatCount ?? 0,
    isGenerating: extra.isGenerating ?? false,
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
  mocks.patchJson.mockResolvedValue({ ok: true, orderedIds: [] });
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

  it("dots a project with unread chats, and shows a spinner while one generates", async () => {
    mocks.fetchJson.mockResolvedValue({
      projects: [
        project("p-unread", "Unread project", { unreadChatCount: 2 }),
        project("p-run", "Running project", { isGenerating: true, unreadChatCount: 1 }),
        project("p-quiet", "Quiet project"),
      ],
    });

    render(<ProjectsIndex />);

    await screen.findByText("Unread project");
    expect(screen.getAllByRole("img", { name: "Unread chats" })).toHaveLength(1);
    expect(document.querySelector("svg[aria-label=Generating]")).not.toBeNull();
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

describe("ProjectsIndex drag to reorder", () => {
  const CODE_PROJECTS = [
    project("p-1", "Alpha", { kind: "code" }),
    project("p-2", "Beta", { kind: "code" }),
    project("p-3", "Gamma", { kind: "code" }),
  ];

  it("drags a project onto another of the same kind and persists the order", async () => {
    mocks.fetchJson.mockResolvedValue({ projects: CODE_PROJECTS });
    const { container } = render(<ProjectsIndex />);
    await waitFor(() =>
      expect(container.querySelectorAll('[data-slot="project-row"]')).toHaveLength(3),
    );

    const rows = Array.from(
      container.querySelectorAll('[data-slot="project-row"]'),
    ) as HTMLElement[];
    const alpha = rows[0]!;
    const gamma = rows[2]!;
    dispatchDrag(alpha, "dragstart");
    dispatchDrag(gamma, "dragover");
    dispatchDrag(alpha, "dragend");

    // Alpha moved past Gamma: Beta, Gamma, Alpha.
    await waitFor(() =>
      expect(mocks.patchJson).toHaveBeenCalledWith("/api/coder/projects", {
        orderedIds: ["p-2", "p-3", "p-1"],
      }),
    );
  });

  it("refuses a move across kinds and persists nothing", async () => {
    const { container } = render(<ProjectsIndex />);
    await waitFor(() =>
      expect(container.querySelectorAll('[data-slot="project-row"]')).toHaveLength(2),
    );
    // The fixture: p-1 (code) and p-2 (docs).
    const rows = Array.from(
      container.querySelectorAll('[data-slot="project-row"]'),
    ) as HTMLElement[];
    const code = rows[0]!;
    const docs = rows[1]!;

    dispatchDrag(code, "dragstart");
    dispatchDrag(docs, "dragover");
    dispatchDrag(code, "dragend");

    expect(mocks.patchJson).not.toHaveBeenCalled();
  });

  it("moves a project one place with the row's buttons and persists the order", async () => {
    mocks.fetchJson.mockResolvedValue({ projects: CODE_PROJECTS });
    render(<ProjectsIndex />);
    await screen.findByText("Alpha");

    fireEvent.click(screen.getByRole("button", { name: "Move Gamma up" }));

    await waitFor(() =>
      expect(mocks.patchJson).toHaveBeenCalledWith("/api/coder/projects", {
        orderedIds: ["p-1", "p-3", "p-2"],
      }),
    );
  });

  it("disables the first project's up and the last project's down", async () => {
    mocks.fetchJson.mockResolvedValue({ projects: CODE_PROJECTS });
    render(<ProjectsIndex />);
    await screen.findByText("Alpha");

    expect(screen.getByRole("button", { name: "Move Alpha up" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Move Gamma down" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Move Beta up" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Move Beta down" })).toBeEnabled();
  });

  it("snaps the rows back when the save fails", async () => {
    mocks.fetchJson.mockResolvedValue({ projects: CODE_PROJECTS });
    mocks.patchJson.mockRejectedValue(new Error("boom"));
    const { container } = render(<ProjectsIndex />);
    await screen.findByText("Alpha");

    fireEvent.click(screen.getByRole("button", { name: "Move Gamma up" }));

    expect(await screen.findByText("boom")).toBeInTheDocument();
    const rows = Array.from(container.querySelectorAll('[data-slot="project-row"]')).map(
      (row) => (row as HTMLElement).textContent,
    );
    expect(rows[0]).toContain("Alpha");
    expect(rows[1]).toContain("Beta");
    expect(rows[2]).toContain("Gamma");
  });

  it("persists nothing when the drag changed nothing", async () => {
    mocks.fetchJson.mockResolvedValue({ projects: CODE_PROJECTS });
    const { container } = render(<ProjectsIndex />);
    await waitFor(() =>
      expect(container.querySelectorAll('[data-slot="project-row"]')).toHaveLength(3),
    );
    const rows = Array.from(
      container.querySelectorAll('[data-slot="project-row"]'),
    ) as HTMLElement[];
    const alpha = rows[0]!;

    dispatchDrag(alpha, "dragstart");
    dispatchDrag(alpha, "dragover");
    dispatchDrag(alpha, "dragend");

    expect(mocks.patchJson).not.toHaveBeenCalled();
  });
});
