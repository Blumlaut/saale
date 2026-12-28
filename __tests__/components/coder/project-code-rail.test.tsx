// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ProjectCodeRail } from "@/components/coder/project-code-rail";
import { broadcastChatsChanged } from "@/lib/chat/session-events";

/**
 * The GitHub project rail's chat list.
 *
 * Its chats are the same rows the chat view lists, so the rail has to wear the
 * same marks and offers: the generating spinner, picking several to archive or
 * delete, pinning, and the archive behind its fold.
 */

const { routerMock, toast, toastError } = vi.hoisted(() => ({
  routerMock: { push: vi.fn() },
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
  toastError: vi.fn(),
}));
toast.error = toastError;

vi.mock("next/navigation", () => ({
  useRouter: () => routerMock,
  usePathname: () => `/dashboard/coder/${PROJECT_ID}`,
}));
vi.mock("sonner", () => ({ toast }));

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();
const PROJECT_ID = "p-github";

function iso(daysAgo: number) {
  return new Date(NOW - daysAgo * DAY).toISOString();
}

/** One chat row as a code project's sessions endpoint answers it. */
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
    worktree: { branch: `wt/${id}` },
    subagentCount: 0,
    archived: false,
    // A project chat lost its checkout with the archive, so it cannot come back.
    canUnarchive: false,
    createdAt: iso(1),
    updatedAt: iso(0.1),
    lastActivityAt: iso(0.1),
    ...extra,
  };
}

const PROJECT = {
  id: PROJECT_ID,
  name: "saale-github",
  repoPath: "projects/saale-github",
  originUrl: "https://github.com/acme/saale.git",
  defaultBranch: "main",
  kind: "code" as const,
  chatMode: "worktree",
  isOwner: true,
  chats: [],
};

const REPO = { owner: "acme", name: "saale", url: "https://github.com/acme/saale" };

let live: Array<Record<string, unknown>> = [];
let archived: Array<Record<string, unknown>> = [];
let childSubagents: Array<Record<string, unknown>> = [];
let pins: Array<{ kind: "issue"; number: number; title: string }> = [];
let fetchMock: ReturnType<typeof vi.fn>;

const LIST_URL = `/api/chat/sessions?projectId=${PROJECT_ID}`;
const ARCHIVED_URL = `${LIST_URL}&archived=1`;

function json(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200 });
}

function mockServer() {
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (url === `/api/coder/projects/${PROJECT_ID}/issues`) {
      return json({
        repo: REPO,
        threads: [],
        pins,
        triage: { triageEnabled: false, triageModel: null, triageLabels: [] },
        error: null,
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
    if (url === "/api/chat/sessions/delete") {
      const body = JSON.parse(String(init?.body)) as { ids: string[] };
      live = live.filter((row) => !body.ids.includes(String(row.id)));
      archived = archived.filter((row) => !body.ids.includes(String(row.id)));
      return json({ queued: body.ids, failed: [] });
    }
    if (url === "/api/chat/sessions/c-parent/subagents") {
      return json({ subagents: childSubagents });
    }
    if (url.startsWith("/api/chat/sessions/") && method === "PATCH") {
      const body = JSON.parse(String(init?.body)) as { pinned?: boolean };
      const id = url.slice("/api/chat/sessions/".length);
      live = live.map((row) => (row.id === id ? { ...row, pinned: body.pinned } : row));
      return json({ session: { pinned: body.pinned } });
    }
    if (url === ARCHIVED_URL) return json({ sessions: archived });
    if (url === LIST_URL) {
      return json({
        project: {
          id: PROJECT_ID,
          name: PROJECT.name,
          slug: "saale-github",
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
  childSubagents = [];
  pins = [];
  mockServer();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderRail(activeSessionId?: string) {
  return render(
    <ProjectCodeRail
      project={PROJECT}
      repo={REPO}
      activeThread={null}
      activeList={null}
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

describe("ProjectCodeRail chats", () => {
  it("shows the generating spinner and hides the unread dot beside it", async () => {
    live = [
      chat("c-run", "Running chat", { isGenerating: true, unread: true }),
      chat("c-idle", "Unread chat", { unread: true }),
    ];
    renderRail();

    await screen.findByText("Running chat");

    expect(document.querySelector('svg[aria-label="Generating"]')).not.toBeNull();
    expect(rowOf("Running chat").querySelector('[role="img"][aria-label="Unread"]')).toBeNull();
    expect(rowOf("Unread chat").querySelector('[role="img"][aria-label="Unread"]')).not.toBeNull();
  });

  it("folds a chat's subagents under its row like the normal sidebar", async () => {
    live = [chat("c-parent", "Parent chat", { subagentCount: 2 })];
    childSubagents = [
      {
        id: "c-child",
        title: "Check the lock order",
        name: "Brisk Otter",
        role: "scout",
        roleLabel: "Scout",
        status: "idle",
        activeToolName: null,
        messageCount: 2,
        lastActivityAt: iso(0.1),
        href: `/dashboard/coder/${PROJECT_ID}/c-child`,
      },
    ];
    renderRail();

    await screen.findByText("Parent chat");
    fireEvent.click(screen.getByRole("button", { name: "Show 2 subagents" }));

    const child = await screen.findByRole("link", { name: /Check the lock order/ });
    expect(child).toHaveAttribute("href", `/dashboard/coder/${PROJECT_ID}/c-child`);
    expect(
      screen.getByRole("button", { name: "Actions for Check the lock order" }),
    ).toBeInTheDocument();
  });

  it("highlights the open chat and links each row to its page", async () => {
    live = [chat("c-one", "First chat"), chat("c-two", "Second chat")];
    renderRail("c-one");

    await screen.findByText("First chat");

    expect(rowLink("First chat")).toHaveAttribute("href", `/dashboard/coder/${PROJECT_ID}/c-one`);
    expect(rowOf("First chat").className).toContain("bg-accent/70");
    expect(rowOf("Second chat").className).not.toContain("bg-accent/70");
  });

  it("picks chats with ctrl-click and archives them from the selection bar", async () => {
    live = [chat("c-one", "First chat"), chat("c-two", "Second chat")];
    renderRail();

    await screen.findByText("First chat");
    fireEvent.click(rowLink("First chat"), { ctrlKey: true });
    fireEvent.click(rowLink("Second chat"), { ctrlKey: true });
    expect(screen.getByText("2 selected")).toBeInTheDocument();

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
    // Both rows left the list and the archive fold now holds them.
    await waitFor(() => expect(screen.queryByText("First chat")).not.toBeInTheDocument());
    expect(screen.queryByText("2 selected")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show archived chats" })).toBeInTheDocument();
  });

  it("exits the selection with Escape", async () => {
    live = [chat("c-one", "First chat")];
    renderRail();

    await screen.findByText("First chat");
    fireEvent.click(rowLink("First chat"), { ctrlKey: true });
    expect(screen.getByText("1 selected")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByText("1 selected")).not.toBeInTheDocument();
  });

  it("offers no way back from the archive for a project chat, only a delete", async () => {
    live = [chat("c-live", "Live chat")];
    archived = [
      chat("c-old", "Old project chat", { archived: true, canUnarchive: false, worktree: null }),
    ];
    renderRail();

    await screen.findByText("Live chat");
    fireEvent.click(screen.getByRole("button", { name: "Show archived chats" }));
    await screen.findByText("Old project chat");

    expect(fetchMock).toHaveBeenCalledWith(ARCHIVED_URL, undefined);
    fireEvent.click(screen.getByRole("button", { name: "Actions for Old project chat" }));
    expect(screen.queryByRole("menuitem", { name: "Unarchive chat" })).not.toBeInTheDocument();
    expect(await screen.findByRole("menuitem", { name: "Delete chat" })).toBeInTheDocument();
  });

  it("deletes picked chats after the confirmation", async () => {
    live = [chat("c-one", "First chat"), chat("c-two", "Second chat")];
    renderRail();

    await screen.findByText("First chat");
    fireEvent.click(rowLink("First chat"), { ctrlKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Delete 1 selected chat" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/chat/sessions/delete",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ ids: ["c-one"] }),
        }),
      ),
    );
    await waitFor(() => expect(screen.queryByText("First chat")).not.toBeInTheDocument());
    expect(screen.getByText("Second chat")).toBeInTheDocument();
  });

  it("pins a chat from its row menu into the pinned group", async () => {
    live = [chat("c-one", "First chat")];
    renderRail();

    await screen.findByText("First chat");
    fireEvent.click(screen.getByRole("button", { name: "Actions for First chat" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Pin chat" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/chat/sessions/c-one",
        expect.objectContaining({ method: "PATCH", body: JSON.stringify({ pinned: true }) }),
      ),
    );
    expect(await screen.findByText("Pinned")).toBeInTheDocument();
  });

  it("hides the unpin control on pinned issues from a project member", async () => {
    pins = [{ kind: "issue", number: 7, title: "Fix the deploy" }];
    render(
      <ProjectCodeRail
        project={{ ...PROJECT, isOwner: false }}
        repo={REPO}
        activeThread={null}
        activeList={null}
      />,
    );

    expect(await screen.findByRole("button", { name: /Fix the deploy/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Unpin issue #7 from the rail" })).toBeNull();
  });

  it("re-reads when a chat changes elsewhere and counts the heading live", async () => {
    live = [chat("c-one", "First chat")];
    renderRail();

    await screen.findByText("First chat");
    expect(screen.getByText("Chats").parentElement).toHaveTextContent("1");

    live = [chat("c-one", "First chat"), chat("c-two", "Started elsewhere")];
    act(() => {
      broadcastChatsChanged();
    });

    expect(await screen.findByText("Started elsewhere")).toBeInTheDocument();
    expect(screen.getByText("Chats").parentElement).toHaveTextContent("2");
  });
});
