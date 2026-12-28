// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ProjectDocsRail } from "@/components/coder/project-docs-rail";

/**
 * The documents project rail's chat list.
 *
 * Its chats are the shared chat rows, the same as the chat view lists, so a
 * generating chat spins, several can be picked and archived, and a chat's link
 * carries the document the rail has open into its panel.
 */

const { routerMock, toast } = vi.hoisted(() => ({
  routerMock: { push: vi.fn(), replace: vi.fn() },
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), warning: vi.fn() }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => routerMock,
  usePathname: () => `/dashboard/coder/${PROJECT_ID}`,
}));
vi.mock("sonner", () => ({ toast }));

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();
const PROJECT_ID = "p-docs";
const ROOT = "/w/e2e-user/projects/docs";

function iso(daysAgo: number) {
  return new Date(NOW - daysAgo * DAY).toISOString();
}

function chat(id: string, title: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    title,
    temporary: false,
    pinned: false,
    messageCount: 1,
    watcherCount: 0,
    isGenerating: false,
    unread: false,
    deleting: false,
    archiving: false,
    deleteError: null,
    deleteErrorCode: null,
    archiveError: null,
    archiveErrorCode: null,
    origin: "user",
    worktree: null,
    subagentCount: 0,
    archived: false,
    canUnarchive: false,
    createdAt: iso(1),
    updatedAt: iso(0.1),
    lastActivityAt: iso(0.1),
    ...extra,
  };
}

const PROJECT = {
  id: PROJECT_ID,
  name: "2026 quarterly reviews",
  repoPath: "projects/docs",
  originUrl: null,
  defaultBranch: "main",
  kind: "docs" as const,
  chatMode: "repo",
  isOwner: true,
  chats: [],
};

const LIST_URL = `/api/chat/sessions?projectId=${PROJECT_ID}`;
const ARCHIVED_URL = `${LIST_URL}&archived=1`;

let live: Array<Record<string, unknown>> = [];
let archived: Array<Record<string, unknown>> = [];
let fetchMock: ReturnType<typeof vi.fn>;

function json(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200 });
}

function mockServer() {
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (url.startsWith("/api/files/list?")) {
      return json({
        target: {
          id: "user",
          label: "files",
          root: "/w/e2e-user",
          capabilities: { upload: true, createFile: true, rename: true, remove: true },
        },
        path: ROOT,
        entries: [
          {
            name: "q3-review.md",
            path: `${ROOT}/q3-review.md`,
            kind: "file",
            size: 850,
            modified: NOW,
            writable: true,
          },
        ],
        truncated: false,
      });
    }
    if (url === "/api/chat/sessions/archive") {
      const body = JSON.parse(String(init?.body)) as { ids: string[]; archived: boolean };
      if (body.archived) {
        for (const id of body.ids) {
          const moved = live.find((row) => row.id === id);
          if (moved) archived = [...archived, { ...moved, archived: true }];
        }
        live = live.filter((row) => !body.ids.includes(String(row.id)));
      }
      return json({ archived: body.ids, failed: [] });
    }
    if (url === ARCHIVED_URL) return json({ sessions: archived });
    if (url === LIST_URL) {
      return json({
        project: {
          id: PROJECT_ID,
          name: PROJECT.name,
          slug: "docs",
          defaultBranch: "main",
        },
        sessions: live,
        archivedCount: archived.length,
      });
    }
    if (url === "/api/chat/sessions" && method === "POST") {
      return json({ session: { id: "c-new" } });
    }
    if (url === "/api/settings") return json({ settings: {} });
    throw new Error(`unexpected fetch ${method} ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
}

beforeEach(() => {
  vi.clearAllMocks();
  live = [];
  archived = [];
  mockServer();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderRail(activeDoc: string | null = null, activeSessionId?: string) {
  return render(
    <ProjectDocsRail
      project={PROJECT}
      activeDoc={activeDoc}
      {...(activeSessionId ? { activeSessionId } : {})}
    />,
  );
}

function rowOf(title: string) {
  return screen.getByText(title).closest("[data-slot=session-row]") as HTMLElement;
}

function rowLink(title: string) {
  return rowOf(title).querySelector("a") as HTMLElement;
}

describe("ProjectDocsRail chats", () => {
  it("lists the folder's files beside the chats, spinning a generating one", async () => {
    live = [
      chat("c-run", "Q3 numbers check", { isGenerating: true, unread: true }),
      chat("c-plain", "Q2 numbers check"),
    ];
    renderRail();

    // The folder's own rows are still there above the chats.
    expect(await screen.findByRole("button", { name: /^q3-review\.md/ })).toBeInTheDocument();
    await screen.findByText("Q3 numbers check");

    expect(fetchMock).toHaveBeenCalledWith(
      `/api/files/list?target=${encodeURIComponent(`project:${PROJECT_ID}`)}&path=${encodeURIComponent("projects/docs")}`,
      undefined,
    );

    expect(document.querySelector('svg[aria-label="Generating"]')).not.toBeNull();
    expect(rowOf("Q3 numbers check").querySelector('[role="img"][aria-label="Unread"]')).toBeNull();
    expect(rowLink("Q2 numbers check")).toHaveAttribute(
      "href",
      `/dashboard/coder/${PROJECT_ID}/c-plain`,
    );
  });

  it("carries the open document into a chat's link and highlights the open chat", async () => {
    live = [chat("c-one", "Q3 numbers check")];
    renderRail("projects/docs/q3-review.md", "c-one");

    await screen.findByText("Q3 numbers check");

    expect(rowLink("Q3 numbers check")).toHaveAttribute(
      "href",
      `/dashboard/coder/${PROJECT_ID}/c-one?doc=${encodeURIComponent("projects/docs/q3-review.md")}`,
    );
    expect(rowOf("Q3 numbers check").className).toContain("bg-accent/70");
  });

  it("picks chats and archives them from the selection bar", async () => {
    live = [chat("c-one", "First chat"), chat("c-two", "Second chat")];
    renderRail();

    await screen.findByText("First chat");
    fireEvent.click(rowLink("First chat"), { ctrlKey: true });
    fireEvent.click(rowLink("Second chat"), { ctrlKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Archive 2 selected chats" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/chat/sessions/archive",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ ids: ["c-one", "c-two"], archived: true }),
        }),
      ),
    );
    await waitFor(() => expect(screen.queryByText("First chat")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Show archived chats" })).toBeInTheDocument();
  });

  it("archives a chat from its row menu and offers no unarchive for a project chat", async () => {
    live = [chat("c-one", "First chat")];
    renderRail();

    await screen.findByText("First chat");
    fireEvent.click(screen.getByRole("button", { name: "Actions for First chat" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Archive chat" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/chat/sessions/archive",
        expect.objectContaining({
          body: JSON.stringify({ ids: ["c-one"], archived: true }),
        }),
      ),
    );

    fireEvent.click(await screen.findByRole("button", { name: "Show archived chats" }));
    expect(fetchMock).toHaveBeenCalledWith(ARCHIVED_URL, undefined);
    // The row comes back behind the fold, with no way out but a delete.
    fireEvent.click(await screen.findByRole("button", { name: "Actions for First chat" }));
    expect(screen.queryByRole("menuitem", { name: "Unarchive chat" })).not.toBeInTheDocument();
  });
});
