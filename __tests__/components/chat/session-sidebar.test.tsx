// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import "@testing-library/jest-dom/vitest";
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { SessionSidebar } from "@/components/chat/session-sidebar";
import { FeaturesProvider } from "@/components/providers/features-provider";
import { defaultFeatures } from "@/lib/permissions/features";
import { WORKTREE_KEPT_CODE } from "@/lib/coder/force-delete";
import { broadcastChatsChanged } from "@/lib/chat/session-events";
import { ROW_WORK_POLL_MS } from "@/hooks/use-row-work-poll";
import { LONG_PRESS_MS } from "@/hooks/use-long-press";

/**
 * The sidebar keeps recent chats in the open and puts the archived ones behind
 * a fold at the bottom, so a long history never buries the chats you are in.
 */

const { routerMock, toast, toastError } = vi.hoisted(() => ({
  routerMock: { push: vi.fn() },
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
  toastError: vi.fn(),
}));
toast.error = toastError;

vi.mock("next/navigation", () => ({
  useRouter: () => routerMock,
}));

vi.mock("sonner", () => ({ toast }));

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();

function iso(daysAgo: number) {
  return new Date(NOW - daysAgo * DAY).toISOString();
}

function session(id: string, title: string, daysAgo: number, watcherCount = 0, pinned = false) {
  return {
    id,
    title,
    temporary: false,
    pinned,
    messageCount: 3,
    watcherCount,
    createdAt: iso(daysAgo + 1),
    updatedAt: iso(daysAgo),
    lastActivityAt: iso(daysAgo),
    // What the list answers for a chat that is live and not in a project.
    archived: false,
    canUnarchive: true,
  };
}

const SESSIONS = [
  session("s-fresh", "Fresh chat", 0.2),
  session("s-recent", "Recent chat", 3),
  session("s-stale", "Stale chat", 9),
  session("s-ancient", "Ancient chat", 40),
];

let fetchMock: ReturnType<typeof vi.fn>;

/** The project a coder chat list belongs to, as its header names it. */
type ProjectHeader = { id: string; name: string; slug: string; defaultBranch: string };

const PROJECT: ProjectHeader = {
  id: "project-1",
  name: "Saale Web",
  slug: "saale-web",
  defaultBranch: "main",
};

/** Server answer for a delete: ids on their way out, ids it could not start. */
type DeleteAnswer = {
  queued: string[];
  failed: Array<{ sessionId: string; error: string; code?: string }>;
};

/** The list URL the last mock answered, so a test can assert on the call. */
let listUrl = "/api/chat/sessions";

/** The list the server answers with now, so a test can retire a row. */
let listSessions: Array<Record<string, unknown>> = SESSIONS;

/** The archive behind the fold, which a test fills when it wants one. */
let archivedSessions: Array<Record<string, unknown>> = [];
/** The archived chats a list read may be told about without reading them. */
let listArchivedCount = 0;

/** The chats the server is still removing, which its list answers mark. */
let deletingNow = new Set<string>();

function mockSessions(
  sessions: Array<Record<string, unknown>> = SESSIONS,
  answer?: DeleteAnswer | DeleteAnswer[],
  project?: ProjectHeader,
  archived: Array<Record<string, unknown>> = [],
) {
  listSessions = sessions;
  archivedSessions = archived;
  listArchivedCount = archived.length;
  deletingNow = new Set();
  listUrl = project ? `/api/chat/sessions?projectId=${project.id}` : "/api/chat/sessions";
  // A list of answers answers one request each. the second one is the retry.
  const answers = Array.isArray(answer) ? [...answer] : null;
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/chat/sessions/delete") {
      const { ids } = JSON.parse(String(init?.body)) as { ids: string[]; force?: boolean };
      const reply: DeleteAnswer = answers?.shift() ??
        (Array.isArray(answer) ? { queued: [], failed: [] } : answer) ?? {
          queued: ids,
          failed: [],
        };
      for (const id of reply.queued) deletingNow.add(id);
      return new Response(JSON.stringify(reply), { status: 200 });
    }
    if (url === "/api/chat/sessions/archive") {
      const { ids, archived } = JSON.parse(String(init?.body)) as {
        ids: string[];
        archived: boolean;
      };
      const moved = ids.map((id) => {
        const row =
          archivedSessions.find((chat) => chat.id === id) ??
          listSessions.find((chat) => chat.id === id);
        return { ...(row ?? { id }), archived };
      });
      if (archived) {
        listSessions = listSessions.filter((chat) => !ids.includes(String(chat.id)));
        archivedSessions = [...archivedSessions, ...moved];
      } else {
        archivedSessions = archivedSessions.filter((chat) => !ids.includes(String(chat.id)));
        listSessions = [...listSessions, ...moved];
      }
      listArchivedCount = archivedSessions.length;
      return new Response(JSON.stringify({ archived: ids, failed: [] }), { status: 200 });
    }
    // The archive is a read of its own, and it is asked for when it is opened.
    if (url === `${listUrl}${listUrl.includes("?") ? "&" : "?"}archived=1`) {
      return new Response(JSON.stringify({ sessions: archivedSessions, project: null }), {
        status: 200,
      });
    }
    // Pin/unpin rides on the chat's own PATCH, and the list the next read
    // answers is the one the server has after it.
    if (url.startsWith("/api/chat/sessions/") && init?.method === "PATCH") {
      const body = JSON.parse(String(init.body)) as { pinned?: boolean };
      const id = url.split("/").pop();
      if (typeof body.pinned === "boolean") {
        listSessions = listSessions.map((chat) =>
          chat.id === id ? { ...chat, pinned: body.pinned } : chat,
        );
      }
      return new Response(JSON.stringify({ session: { pinned: body.pinned } }), { status: 200 });
    }
    expect(url).toBe(listUrl);
    // A chat the server is removing comes back marked, which is the greyed row.
    const sessions = listSessions.map((chat) =>
      deletingNow.has(String(chat.id)) ? { ...chat, deleting: true } : chat,
    );
    return new Response(
      JSON.stringify({ sessions, project: project ?? null, archivedCount: listArchivedCount }),
      { status: 200 },
    );
  });
  vi.stubGlobal("fetch", fetchMock);
}

/** The list as the server has it now: a chat it removed is no longer in it. */
function serveList(sessions: Array<Record<string, unknown>>) {
  listSessions = sessions;
}

/** The row a title sits in, which is what a delete marks. */
function rowOf(title: string) {
  return screen.getByText(title).closest("[data-slot=session-row]") as HTMLElement;
}

/** A chat of a project: the same row, with the checkout it runs in. */
function coderChat(id: string, title: string, extra: Record<string, unknown> = {}) {
  return {
    ...session(id, title, 0.2),
    origin: "user",
    worktree: { branch: `coder/${id}` },
    ...extra,
  };
}

/** The row's link  the click target that opens (or selects) a chat. */
function rowLink(title: string) {
  return screen.getByText(title).closest("a") as HTMLElement;
}

async function renderSidebar(activeSessionId?: string, expected = "Fresh chat") {
  const view = render(<SessionSidebar {...(activeSessionId ? { activeSessionId } : {})} />);
  await screen.findByText(expected);
  return view;
}

async function renderProjectSidebar(activeSessionId?: string, expected = "Fix the sidebar") {
  const view = render(
    <SessionSidebar
      projectId={PROJECT.id}
      {...(activeSessionId ? { activeSessionId } : {})}
      onNewChat={vi.fn()}
    />,
  );
  await screen.findByText(expected);
  return view;
}

/** Open a row's action menu (the ⋯ button lives behind a hover state on pointer devices). */
async function revealRowActions(title: string) {
  fireEvent.click(await screen.findByRole("button", { name: `Actions for ${title}` }));
}

beforeEach(() => {
  vi.clearAllMocks();
  mockSessions();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("SessionSidebar archive", () => {
  it("offers the fold only when the server has archived chats", async () => {
    await renderSidebar();

    expect(screen.queryByText("Archived chats")).not.toBeInTheDocument();
    expect(screen.getByText("Fresh chat")).toBeInTheDocument();
  });

  it("reads the archive when the fold is opened, not before", async () => {
    mockSessions(SESSIONS, undefined, undefined, [
      { ...session("s-old", "Old chat", 30), archived: true, canUnarchive: true },
    ]);

    await renderSidebar();

    // Nothing behind the fold, so the archive is still unread.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const trigger = screen.getByRole("button", { name: "Show archived chats" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(trigger);

    expect(await screen.findByText("Old chat")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("/api/chat/sessions?archived=1", undefined);

    fireEvent.click(screen.getByRole("button", { name: "Hide archived chats" }));
    await waitFor(() => expect(screen.queryByText("Old chat")).not.toBeInTheDocument());
    // Opening it again does not read the archive a second time.
    fireEvent.click(screen.getByRole("button", { name: "Show archived chats" }));
    expect(await screen.findByText("Old chat")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("archives a chat from its row menu and takes it out of the list", async () => {
    mockSessions();
    await renderSidebar();

    await revealRowActions("Fresh chat");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Archive chat" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/chat/sessions/archive",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ ids: ["s-fresh"], archived: true }),
        }),
      ),
    );
  });

  it("hands back the list when the project chat it was reading is archived", async () => {
    mockSessions(
      [coderChat("s-live", "Fix the sidebar", { canUnarchive: false })],
      undefined,
      PROJECT,
    );
    await renderProjectSidebar("s-live");

    await revealRowActions("Fix the sidebar");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Archive chat" }));

    // Nothing is left for it to run in, so the conversation cannot stay open.
    await waitFor(() => expect(routerMock.push).toHaveBeenCalledWith("/dashboard/coder/project-1"));
  });

  it("leaves the open conversation where it is for an ordinary chat", async () => {
    await renderSidebar("s-fresh");

    await revealRowActions("Fresh chat");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Archive chat" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/chat/sessions/archive", expect.anything()),
    );
    // A message brings it back, so there is nothing to leave behind.
    expect(routerMock.push).not.toHaveBeenCalled();
  });

  it("keeps the row greyed until the server has archived it", async () => {
    const rows: Array<Record<string, unknown>> = [
      session("s-fresh", "Fresh chat", 0.2),
      session("s-recent", "Recent chat", 3),
    ];
    mockSessions(rows);
    await renderSidebar();
    const answer = fetchMock.getMockImplementation() as unknown as (
      url: string,
      init?: RequestInit,
    ) => Promise<Response>;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
      url === "/api/chat/sessions/archive"
        ? new Response(JSON.stringify({ archived: ["s-fresh"], failed: [] }), { status: 200 })
        : answer(url, init),
    );
    // The list the server answers says the archive has not landed yet.
    rows[0] = { ...rows[0]!, archiving: true };

    await revealRowActions("Fresh chat");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Archive chat" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/chat/sessions/archive",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ ids: ["s-fresh"], archived: true }),
        }),
      ),
    );
    // The request answered at once, and the row stays greyed until the server
    // says the archive is done.
    await waitFor(() => expect(rowOf("Fresh chat")).toHaveAttribute("aria-busy", "true"));
    expect(document.querySelector('svg[aria-label="Archiving"]')).not.toBeNull();

    rows.splice(0, 1);
    act(() => broadcastChatsChanged());

    await waitFor(() => expect(screen.queryByText("Fresh chat")).not.toBeInTheDocument());
  });

  it("keeps the row greyed when a refetch started before the answer lands after it", async () => {
    const rows: Array<Record<string, unknown>> = [
      session("s-fresh", "Fresh chat", 0.2),
      session("s-recent", "Recent chat", 3),
    ];
    mockSessions(rows);
    serveList(rows);
    await renderSidebar();
    const answer = fetchMock.getMockImplementation() as unknown as (
      url: string,
      init?: RequestInit,
    ) => Promise<Response>;
    // The archive answer does not move the row: the runner has not landed it.
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === "/api/chat/sessions/archive")
        return new Response(JSON.stringify({ archived: ["s-fresh"], failed: [] }), {
          status: 200,
        });
      return answer(url, init);
    });
    const staleSnapshot = JSON.parse(JSON.stringify(rows)) as Array<Record<string, unknown>>;
    let releaseStale: ((response: Response) => void) | null = null;
    const stale = new Promise<Response>((resolve) => {
      releaseStale = resolve;
    });
    let staleHeld = true;
    const base = fetchMock.getMockImplementation() as unknown as (
      url: string,
      init?: RequestInit,
    ) => Promise<Response>;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === listUrl && staleHeld) {
        staleHeld = false;
        return stale;
      }
      return base(url, init);
    });
    rows[0] = { ...rows[0]!, archiving: true };

    await revealRowActions("Fresh chat");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Archive chat" }));
    // A refetch started while the request was still in flight, before the
    // server marked anything. Its rows predate the mark.
    act(() => broadcastChatsChanged());
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/chat/sessions/archive",
        expect.objectContaining({ method: "POST" }),
      ),
    );
    act(() =>
      releaseStale?.(
        new Response(JSON.stringify({ sessions: staleSnapshot, project: null, archivedCount: 0 }), {
          status: 200,
        }),
      ),
    );
    await waitFor(() => {
      expect(rowOf("Fresh chat")).toHaveAttribute("aria-busy", "true");
      expect(document.querySelector('svg[aria-label="Archiving"]')).not.toBeNull();
    });

    // A refetch started after the answer sees the mark, and the row goes when
    // the archive lands.
    rows.splice(0, 1);
    act(() => broadcastChatsChanged());
    await waitFor(() => expect(screen.queryByText("Fresh chat")).not.toBeInTheDocument());
  });

  it("brings an archived chat back from the fold", async () => {
    mockSessions(SESSIONS, undefined, undefined, [
      { ...session("s-old", "Old chat", 30), archived: true, canUnarchive: true },
    ]);
    await renderSidebar();
    fireEvent.click(screen.getByRole("button", { name: "Show archived chats" }));
    await screen.findByText("Old chat");

    await revealRowActions("Old chat");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Unarchive chat" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/chat/sessions/archive",
        expect.objectContaining({
          body: JSON.stringify({ ids: ["s-old"], archived: false }),
        }),
      ),
    );
  });

  it("asks again before archiving a chat whose checkout holds work", async () => {
    mockSessions(SESSIONS, undefined, undefined, []);
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === "/api/chat/sessions/archive") {
        const body = JSON.parse(String(init?.body)) as { force?: boolean };
        return new Response(
          JSON.stringify(
            body.force
              ? { archived: ["s-fresh"], failed: [] }
              : {
                  archived: [],
                  failed: [
                    {
                      sessionId: "s-fresh",
                      error: "The branch has commits that exist nowhere else.",
                      code: WORKTREE_KEPT_CODE,
                    },
                  ],
                },
          ),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ sessions: listSessions, project: null, archivedCount: 0 }),
        { status: 200 },
      );
    });
    await renderSidebar();

    await revealRowActions("Fresh chat");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Archive chat" }));

    // The box names the reason and what the click throws away, in one go.
    expect(
      await screen.findByText(/The branch has commits that exist nowhere else/),
    ).toBeInTheDocument();
    expect(screen.getByText(/discarding this chat's uncommitted changes/)).toBeInTheDocument();
    expect(screen.getByText("Fresh chat")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Archive anyway" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/chat/sessions/archive",
        expect.objectContaining({
          body: JSON.stringify({ ids: ["s-fresh"], archived: true, force: true }),
        }),
      ),
    );
  });

  it("marks a chat a refused archive left in the list, and retries it forced", async () => {
    mockSessions([
      {
        ...session("s-stuck", "Stuck chat", 0.2),
        archiveError: "The branch wt/s-stuck has commits that exist nowhere else.",
        archiveErrorCode: WORKTREE_KEPT_CODE,
      },
    ]);

    await renderSidebar(undefined, "Stuck chat");
    fireEvent.click(screen.getByRole("button", { name: "Archive failed for Stuck chat" }));

    expect(await screen.findByText("This chat was not archived")).toBeInTheDocument();
    expect(screen.getByText(/commits that exist nowhere else/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Archive anyway" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/chat/sessions/archive",
        expect.objectContaining({
          body: JSON.stringify({ ids: ["s-stuck"], archived: true, force: true }),
        }),
      ),
    );
  });

  it("offers no second question for an archive failure forcing cannot fix", async () => {
    mockSessions([
      {
        ...session("s-stuck", "Stuck chat", 0.2),
        archiveError: "Could not archive the chat",
        archiveErrorCode: null,
      },
    ]);

    await renderSidebar(undefined, "Stuck chat");
    fireEvent.click(screen.getByRole("button", { name: "Archive failed for Stuck chat" }));

    expect(await screen.findByText("This chat was not archived")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Archive anyway" })).not.toBeInTheDocument();
  });

  it("marks the rows when the archive request refuses them", async () => {
    mockSessions();
    await renderSidebar();
    const base = fetchMock.getMockImplementation() as unknown as (
      url: string,
      init?: RequestInit,
    ) => Promise<Response>;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url !== "/api/chat/sessions/archive") return base(url, init);
      // The server keeps the reason on the row before it answers the refusal.
      listSessions = listSessions.map((chat) =>
        chat.id === "s-fresh"
          ? { ...chat, archiveError: "Could not archive the chat", archiveErrorCode: null }
          : chat,
      );
      return new Response(
        JSON.stringify({
          archived: [],
          failed: [{ sessionId: "s-fresh", error: "Could not archive the chat" }],
        }),
        { status: 200 },
      );
    });

    await revealRowActions("Fresh chat");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Archive chat" }));

    // The spinner gives way to the mark, so the chat that stayed says why.
    expect(
      await screen.findByRole("button", { name: "Archive failed for Fresh chat" }),
    ).toBeInTheDocument();
    expect(rowOf("Fresh chat")).not.toHaveAttribute("aria-busy");
    expect(toast).not.toHaveBeenCalled();
  });

  it("offers no way back for an archived project chat", async () => {
    mockSessions([coderChat("s-live", "Fix the sidebar")], undefined, PROJECT, [
      {
        ...coderChat("s-old", "Old project chat"),
        archived: true,
        canUnarchive: false,
        worktree: null,
      },
    ]);
    await renderProjectSidebar();
    fireEvent.click(screen.getByRole("button", { name: "Show archived chats" }));
    await screen.findByText("Old project chat");

    await revealRowActions("Old project chat");
    expect(screen.queryByRole("menuitem", { name: "Unarchive chat" })).not.toBeInTheDocument();
    // It can still be deleted.
    expect(await screen.findByRole("menuitem", { name: "Delete chat" })).toBeInTheDocument();
  });

  it("deletes an archived chat from its own row", async () => {
    mockSessions(SESSIONS, { queued: ["s-old"], failed: [] }, undefined, [
      { ...session("s-old", "Old chat", 30), archived: true, canUnarchive: true },
    ]);
    await renderSidebar();
    fireEvent.click(screen.getByRole("button", { name: "Show archived chats" }));
    await screen.findByText("Old chat");

    await revealRowActions("Old chat");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete chat" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));

    await waitFor(() => expect(rowOf("Old chat")).toHaveAttribute("aria-busy", "true"));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/chat/sessions/delete",
      expect.objectContaining({ body: JSON.stringify({ ids: ["s-old"] }) }),
    );
  });
});

describe("SessionSidebar deletes", () => {
  it("drops the row once the server has removed the chat", async () => {
    mockSessions([session("s-doomed", "Doomed chat", 0.2), session("s-kept", "Kept chat", 0.3)], {
      queued: ["s-doomed"],
      failed: [],
    });

    await renderSidebar(undefined, "Doomed chat");
    await revealRowActions("Doomed chat");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete chat" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(rowOf("Doomed chat")).toHaveAttribute("aria-busy", "true"));

    // The list is asked again while a row is on its way out, and stops asking
    // once the server has nothing left to remove.
    serveList([session("s-kept", "Kept chat", 0.3)]);
    await waitFor(() => expect(screen.queryByText("Doomed chat")).not.toBeInTheDocument(), {
      timeout: ROW_WORK_POLL_MS * 2,
    });
    expect(screen.getByText("Kept chat")).toBeInTheDocument();
  });

  it("warns in the confirmation box when the chat has watchers attached", async () => {
    mockSessions([session("s-watch", "Watched chat", 0.2, 2)]);

    await renderSidebar(undefined, "Watched chat");
    await revealRowActions("Watched chat");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete chat" }));

    const box = await screen.findByText("Delete 1 chat?");
    const description = box.closest("[role=alertdialog]") as HTMLElement;
    expect(description.textContent).toContain("2 watchers");
    expect(description.textContent).toContain("scheduled checks stop immediately");
  });

  it("asks again before discarding a checkout's uncommitted changes", async () => {
    mockSessions(SESSIONS, [
      {
        queued: [],
        failed: [
          {
            sessionId: "s-fresh",
            error: "The checkout has changes that were never committed.",
            code: WORKTREE_KEPT_CODE,
          },
        ],
      },
      { queued: ["s-fresh"], failed: [] },
    ]);
    await renderSidebar();

    await revealRowActions("Fresh chat");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete chat" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));

    // git refused, so the box stays open and names what is at stake.
    const again = await screen.findByRole("button", { name: "Delete anyway" });
    expect(screen.getByText(/discarding this chat's uncommitted changes/)).toBeInTheDocument();
    expect(screen.getByText("Fresh chat")).toBeInTheDocument();
    // The row came back out of the grey: nothing is deleting it.
    expect(rowOf("Fresh chat")).not.toHaveAttribute("aria-busy");
    expect(toastError).not.toHaveBeenCalled();

    fireEvent.click(again);

    await waitFor(() => expect(rowOf("Fresh chat")).toHaveAttribute("aria-busy", "true"));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/chat/sessions/delete",
      expect.objectContaining({ body: JSON.stringify({ ids: ["s-fresh"], force: true }) }),
    );
  });

  it("shows a failure it cannot force instead of offering a retry", async () => {
    mockSessions(SESSIONS, {
      queued: [],
      failed: [{ sessionId: "s-fresh", error: "Chat not found: s-fresh" }],
    });
    await renderSidebar();

    await revealRowActions("Fresh chat");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete chat" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));

    expect(await screen.findByText("Chat not found: s-fresh")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete anyway" })).not.toBeInTheDocument();
    expect(screen.getByText("Fresh chat")).toBeInTheDocument();
  });

  it("marks a chat whose delete stopped, and says why when it is clicked", async () => {
    mockSessions([
      {
        ...session("s-failed", "Stuck chat", 0.2),
        deleteError:
          "The checkout is not a git worktree any more, so its files may be the only copy.",
        deleteErrorCode: WORKTREE_KEPT_CODE,
      },
    ]);

    await renderSidebar(undefined, "Stuck chat");
    fireEvent.click(screen.getByRole("button", { name: "Delete failed for Stuck chat" }));

    expect(await screen.findByText("This chat was not deleted")).toBeInTheDocument();
    expect(screen.getByText(/not a git worktree any more/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Delete anyway" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/chat/sessions/delete",
        expect.objectContaining({ body: JSON.stringify({ ids: ["s-failed"], force: true }) }),
      ),
    );
    // The retry greys the row like any other delete.
    await waitFor(() => expect(rowOf("Stuck chat")).toHaveAttribute("aria-busy", "true"));
  });

  it("offers no second question for a failure forcing cannot fix", async () => {
    mockSessions([
      {
        ...session("s-failed", "Stuck chat", 0.2),
        deleteError: "Could not remove the chat",
        deleteErrorCode: null,
      },
    ]);

    await renderSidebar(undefined, "Stuck chat");
    fireEvent.click(screen.getByRole("button", { name: "Delete failed for Stuck chat" }));

    expect(await screen.findByText("This chat was not deleted")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete anyway" })).not.toBeInTheDocument();
  });

  it("offers every row's actions without a hover", async () => {
    // The row's menu is in sight: nothing may hide it until the pointer arrives.
    await renderSidebar();

    for (const title of ["Fresh chat", "Recent chat"]) {
      const trigger = screen.getByRole("button", { name: `Actions for ${title}` });
      expect(trigger.className).not.toMatch(/opacity-0|group-hover/);
    }
  });
});

describe("SessionSidebar watcher mark", () => {
  it("marks the chats a watcher rides along with, and only those", async () => {
    mockSessions([
      session("s-watched", "Watched chat", 0.2, 2),
      session("s-plain", "Plain chat", 0.5),
    ]);

    await renderSidebar(undefined, "Watched chat");

    expect(screen.getByRole("img", { name: "2 watchers attached" })).toBeInTheDocument();
    expect(screen.getAllByRole("img", { name: /watchers? attached/ })).toHaveLength(1);
  });

  it("marks a chat as soon as a watcher is bound to it", async () => {
    const list = [session("s-plain", "Plain chat", 0.2)];
    mockSessions(list);

    await renderSidebar(undefined, "Plain chat");
    expect(screen.queryByRole("img", { name: /watcher/ })).not.toBeInTheDocument();

    // A watcher created in the chat or on the jobs page broadcasts; the list
    // re-reads rather than trusting a count it was never given.
    list[0] = session("s-plain", "Plain chat", 0.2, 1);
    act(() => {
      broadcastChatsChanged();
    });

    expect(await screen.findByRole("img", { name: "1 watcher attached" })).toBeInTheDocument();
  });
});

describe("SessionSidebar unread dot", () => {
  it("dots a chat with activity since it was last seen, and only those", async () => {
    mockSessions([
      { ...session("s-unread", "Unread chat", 0.2), unread: true },
      { ...session("s-read", "Read chat", 0.3), unread: false },
    ]);

    await renderSidebar(undefined, "Unread chat");

    const dots = screen.getAllByRole("img", { name: "Unread" });
    expect(dots).toHaveLength(1);
    expect(rowOf("Unread chat")).toContainElement(dots[0]!);
    expect(rowOf("Read chat")).not.toContainElement(dots[0]!);
  });

  it("shows the spinner instead of the dot while the chat is generating", async () => {
    mockSessions([{ ...session("s-run", "Running chat", 0.2), unread: true, isGenerating: true }]);

    await renderSidebar(undefined, "Running chat");

    expect(screen.queryByRole("img", { name: "Unread" })).not.toBeInTheDocument();
    expect(document.querySelector("svg[aria-label=Generating]")).not.toBeNull();
  });
});

describe("SessionSidebar multi-select", () => {
  it("picks several chats with ctrl-click and deletes them in one request", async () => {
    await renderSidebar();

    fireEvent.click(rowLink("Fresh chat"), { ctrlKey: true });
    fireEvent.click(rowLink("Recent chat"), { ctrlKey: true });

    expect(screen.getByText("2 selected")).toBeInTheDocument();
    // Picking a chat is not opening it.
    expect(rowLink("Fresh chat")).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(screen.getByRole("button", { name: "Delete 2 selected chats" }));
    expect(await screen.findByText("Delete 2 chats?")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    // Both rows stay, greyed, until the server has removed them.
    await waitFor(() => expect(rowOf("Fresh chat")).toHaveAttribute("aria-busy", "true"));
    expect(rowOf("Recent chat")).toHaveAttribute("aria-busy", "true");
    // The selection ends with the deleted chats  the toolbar goes back to a title.
    expect(screen.getByText("Conversations")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/chat/sessions/delete",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ ids: ["s-fresh", "s-recent"] }),
      }),
    );
  });

  it("toggles a chat when the tap lands on its selection box", async () => {
    await renderSidebar();

    fireEvent.click(rowLink("Fresh chat"), { ctrlKey: true });
    const box = rowLink("Recent chat").querySelector('[data-slot="selection-indicator"]');
    expect(box).not.toBeNull();

    // The box is part of the row's single target  one tap, one toggle.
    fireEvent.click(box as HTMLElement);
    expect(screen.getByText("2 selected")).toBeInTheDocument();

    fireEvent.click(box as HTMLElement);
    expect(screen.getByText("1 selected")).toBeInTheDocument();
  });

  it("toggles a chat off by tapping it, and stops selecting with the last one", async () => {
    await renderSidebar();

    fireEvent.click(rowLink("Fresh chat"), { ctrlKey: true });
    fireEvent.click(rowLink("Recent chat"), { ctrlKey: true });

    // A plain tap inside a selection toggles, so the rows stay reachable there.
    fireEvent.click(rowLink("Fresh chat"));
    expect(screen.getByText("1 selected")).toBeInTheDocument();

    fireEvent.click(rowLink("Recent chat"));
    expect(screen.getByText("Conversations")).toBeInTheDocument();
    expect(screen.queryByText(/selected/)).not.toBeInTheDocument();
  });

  it("starts a selection from the row menu and marks the picked rows", async () => {
    await renderSidebar();

    await revealRowActions("Fresh chat");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Select chat" }));

    expect(screen.getByText("1 selected")).toBeInTheDocument();
    expect(rowLink("Fresh chat")).toHaveAttribute("aria-pressed", "true");
    expect(rowLink("Recent chat")).toHaveAttribute("aria-pressed", "false");
  });

  it("keeps the row you held selected without opening it", async () => {
    await renderSidebar();

    vi.useFakeTimers();
    const row = rowLink("Fresh chat");
    fireEvent.pointerDown(row, { pointerType: "touch", button: 0, clientX: 10, clientY: 10 });
    act(() => {
      vi.advanceTimersByTime(LONG_PRESS_MS);
    });

    expect(screen.getByText("1 selected")).toBeInTheDocument();

    // Browsers still send the click that follows the hold; it must not follow
    // the row's link.
    expect(fireEvent.click(row)).toBe(false);
    expect(screen.getByText("1 selected")).toBeInTheDocument();
  });

  it("drops the hold when the finger scrolls instead", async () => {
    await renderSidebar();

    vi.useFakeTimers();
    const row = rowLink("Fresh chat");
    fireEvent.pointerDown(row, { pointerType: "touch", button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(row, { pointerType: "touch", clientX: 10, clientY: 80 });
    act(() => {
      vi.advanceTimersByTime(LONG_PRESS_MS);
    });

    expect(screen.queryByText("1 selected")).not.toBeInTheDocument();

    // A scroll is not a hold, so the tap that ends it still opens the chat.
    expect(fireEvent.click(row)).toBe(true);
  });

  it("exits the selection with Escape", async () => {
    await renderSidebar();

    fireEvent.click(rowLink("Fresh chat"), { ctrlKey: true });
    expect(screen.getByText("1 selected")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByText("Conversations")).toBeInTheDocument();
  });

  it("archives the picked chats in one request and ends the selection", async () => {
    await renderSidebar();

    fireEvent.click(rowLink("Fresh chat"), { ctrlKey: true });
    fireEvent.click(rowLink("Recent chat"), { ctrlKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Archive 2 selected chats" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/chat/sessions/archive",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ ids: ["s-fresh", "s-recent"], archived: true }),
        }),
      ),
    );
    // Both rows are gone, so the toolbar hands the title back.
    await waitFor(() => expect(screen.queryByText("Fresh chat")).not.toBeInTheDocument());
    expect(screen.getByText("Conversations")).toBeInTheDocument();
  });

  it("keeps mass-archived rows greyed and unselected while the list lags", async () => {
    // The server marks chats only when the request lands, so a refetch
    // while it is in flight still answers with the old, unmarked rows.
    let releaseArchive: (() => void) | null = null;
    let marked = new Set<string>();
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        if (url === "/api/chat/sessions/archive") {
          const { ids } = JSON.parse(String(init?.body)) as { ids: string[] };
          return new Promise<Response>((resolve) => {
            releaseArchive = () => {
              marked = new Set(ids);
              resolve(new Response(JSON.stringify({ archived: ids, failed: [] }), { status: 200 }));
            };
          });
        }
        const sessions = SESSIONS.map((chat) => ({
          ...chat,
          archiving: marked.has(String(chat.id)),
        }));
        return Promise.resolve(
          new Response(JSON.stringify({ sessions, project: null, archivedCount: 0 }), {
            status: 200,
          }),
        );
      }),
    );
    await renderSidebar();

    fireEvent.click(rowLink("Fresh chat"), { ctrlKey: true });
    fireEvent.click(rowLink("Recent chat"), { ctrlKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Archive 2 selected chats" }));

    // A refetch landing before the answer must not make the rows clickable.
    act(() => broadcastChatsChanged());
    await waitFor(() => expect(rowOf("Fresh chat")).toHaveAttribute("aria-busy", "true"));
    expect(rowOf("Recent chat")).toHaveAttribute("aria-busy", "true");

    act(() => releaseArchive!());
    await waitFor(() => expect(screen.getByText("Conversations")).toBeInTheDocument());
    // Still in the list, but greyed and not picked.
    expect(rowOf("Fresh chat")).toHaveAttribute("aria-busy", "true");
    expect(rowLink("Fresh chat")).toHaveAttribute("aria-pressed", "false");
  });

  it("asks once for a selection whose checkouts hold work", async () => {
    mockSessions(
      [coderChat("s-one", "First chat"), coderChat("s-two", "Second chat")],
      undefined,
      PROJECT,
    );
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === "/api/chat/sessions/archive") {
        const body = JSON.parse(String(init?.body)) as { ids: string[]; force?: boolean };
        return new Response(
          JSON.stringify(
            body.force
              ? { archived: body.ids, failed: [] }
              : {
                  archived: [],
                  failed: [
                    {
                      sessionId: "s-one",
                      error: "The branch has commits that exist nowhere else.",
                      code: WORKTREE_KEPT_CODE,
                    },
                    {
                      sessionId: "s-two",
                      error: "The branch has commits that exist nowhere else.",
                      code: WORKTREE_KEPT_CODE,
                    },
                  ],
                },
          ),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ sessions: listSessions, project: PROJECT, archivedCount: 0 }),
        { status: 200 },
      );
    });
    await renderProjectSidebar(undefined, "First chat");

    fireEvent.click(rowLink("First chat"), { ctrlKey: true });
    fireEvent.click(rowLink("Second chat"), { ctrlKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Archive 2 selected chats" }));

    // One box for the batch, not one per chat.
    expect(await screen.findByText("Archive 2 chats?")).toBeInTheDocument();
    expect(screen.getByText(/discarding their uncommitted changes/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Archive anyway" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/chat/sessions/archive",
        expect.objectContaining({
          body: JSON.stringify({ ids: ["s-one", "s-two"], archived: true, force: true }),
        }),
      ),
    );
  });

  it("leaves the chat view when the open chat is among the deleted", async () => {
    await renderSidebar("s-fresh");

    fireEvent.click(rowLink("Fresh chat"), { ctrlKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Delete 1 selected chat" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));

    await waitFor(() => expect(routerMock.push).toHaveBeenCalledWith("/dashboard/chat"));
  });

  it("keeps a chat that failed to delete selected for a retry", async () => {
    mockSessions(SESSIONS, {
      queued: ["s-fresh"],
      failed: [{ sessionId: "s-recent", error: "Chat not found: s-recent" }],
    });
    await renderSidebar();

    fireEvent.click(rowLink("Fresh chat"), { ctrlKey: true });
    fireEvent.click(rowLink("Recent chat"), { ctrlKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Delete 2 selected chats" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));

    await waitFor(() => expect(rowOf("Fresh chat")).toHaveAttribute("aria-busy", "true"));
    expect(rowOf("Recent chat")).not.toHaveAttribute("aria-busy");
    expect(screen.getByText("1 selected")).toBeInTheDocument();
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining("1 of 2"));
  });
});

describe("SessionSidebar pinned chats", () => {
  it("sticks a pinned chat above the recency groups, however old it is", async () => {
    mockSessions([
      session("s-fresh", "Fresh chat", 0.2),
      session("s-pinned", "Pinned chat", 40, 0, true),
      session("s-recent", "Recent chat", 3),
    ]);

    await renderSidebar(undefined, "Pinned chat");

    expect(screen.getByText("Pinned")).toBeInTheDocument();
    const pinnedRow = rowLink("Pinned chat");
    const freshRow = rowLink("Fresh chat");
    // Document order is list order: the pinned row sits above the fresh one.
    expect(pinnedRow.compareDocumentPosition(freshRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it("keeps a pinned chat above the fold to the archive", async () => {
    mockSessions(
      [session("s-pinned", "Pinned chat", 40, 0, true), session("s-fresh", "Fresh chat", 0.2)],
      undefined,
      undefined,
      [{ ...session("s-old", "Old chat", 60), archived: true, canUnarchive: true }],
    );

    await renderSidebar(undefined, "Pinned chat");

    expect(screen.getByText("Pinned chat")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show archived chats" })).toBeInTheDocument();
  });

  it("pins a chat from the row menu and offers to unpin it", async () => {
    await renderSidebar();

    await revealRowActions("Fresh chat");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Pin chat" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/chat/sessions/s-fresh",
        expect.objectContaining({ method: "PATCH", body: JSON.stringify({ pinned: true }) }),
      ),
    );
    expect(await screen.findByText("Pinned")).toBeInTheDocument();

    await revealRowActions("Fresh chat");
    expect(await screen.findByRole("menuitem", { name: "Unpin chat" })).toBeInTheDocument();
  });

  it("puts the row back when the server refuses the pin", async () => {
    await renderSidebar();

    fetchMock.mockImplementationOnce(
      async () => new Response(JSON.stringify({ error: "Nope" }), { status: 500 }),
    );
    await revealRowActions("Fresh chat");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Pin chat" }));

    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Could not pin the chat"));
    expect(screen.queryByText("Pinned")).not.toBeInTheDocument();

    await revealRowActions("Fresh chat");
    expect(await screen.findByRole("menuitem", { name: "Pin chat" })).toBeInTheDocument();
  });
});

describe("SessionSidebar new chat", () => {
  it("offers a new chat from the title bar while a chat is open", async () => {
    const onNewChat = vi.fn();
    render(<SessionSidebar activeSessionId="s-1" onNewChat={onNewChat} />);
    await screen.findByText("Fresh chat");

    const header = screen.getByText("Conversations").parentElement as HTMLElement;
    fireEvent.click(within(header).getByRole("button", { name: "New chat" }));

    expect(onNewChat).toHaveBeenCalledTimes(1);
  });

  it("offers nothing to start when the list cannot start a chat", async () => {
    await renderSidebar("s-1");

    expect(screen.queryByRole("button", { name: "New chat" })).not.toBeInTheDocument();
  });
});

describe("SessionSidebar for a coder project", () => {
  it("lists the project's chats under its name, each with the branch it runs in", async () => {
    mockSessions(
      [coderChat("s-1", "Fix the sidebar"), coderChat("s-2", "Ship the panel")],
      undefined,
      PROJECT,
    );

    await renderProjectSidebar();

    expect(fetchMock).toHaveBeenCalledWith("/api/chat/sessions?projectId=project-1", undefined);
    expect(screen.getByText("Saale Web")).toBeInTheDocument();
    expect(screen.getByText("saale-web · main")).toBeInTheDocument();
    expect(screen.getByText("coder/s-1")).toBeInTheDocument();
    // The list's own actions come with it: picking several chats still works.
    expect(screen.getByRole("button", { name: "Actions for Fix the sidebar" })).toBeInTheDocument();
    expect(screen.queryByText("Conversations")).not.toBeInTheDocument();
  });

  it("opens a chat on its project's page", async () => {
    mockSessions([coderChat("s-1", "Fix the sidebar")], undefined, PROJECT);
    await renderProjectSidebar();

    expect(rowLink("Fix the sidebar")).toHaveAttribute("href", "/dashboard/coder/project-1/s-1");
  });

  it("leads back to the project list from the header", async () => {
    mockSessions([coderChat("s-1", "Fix the sidebar")], undefined, PROJECT);
    await renderProjectSidebar();

    fireEvent.click(screen.getByRole("button", { name: "All projects" }));

    expect(routerMock.push).toHaveBeenCalledWith("/dashboard/coder");
  });

  it("leads back to the project page from inside a chat", async () => {
    mockSessions([coderChat("s-1", "Fix the sidebar")], undefined, PROJECT);
    render(
      <SessionSidebar
        projectId={PROJECT.id}
        activeSessionId="s-1"
        onNewChat={vi.fn()}
        up={{ href: `/dashboard/coder/${PROJECT.id}`, label: "Back to the project" }}
      />,
    );
    await screen.findByText("Fix the sidebar");

    fireEvent.click(screen.getByRole("button", { name: "Back to the project" }));

    expect(routerMock.push).toHaveBeenCalledWith(`/dashboard/coder/${PROJECT.id}`);
  });

  it("marks a chat a watcher opened", async () => {
    mockSessions(
      [coderChat("s-1", "Fix the sidebar", { origin: "watcher" }), coderChat("s-2", "Ship it")],
      undefined,
      PROJECT,
    );

    await renderProjectSidebar();

    const row = rowLink("Fix the sidebar").closest("[data-slot=session-row]") as HTMLElement;
    expect(row.textContent).toContain("Bot");
    expect(rowLink("Ship it").closest("[data-slot=session-row]")?.textContent).not.toContain("Bot");
  });

  it("deletes several of a project's chats in one request", async () => {
    mockSessions(
      [coderChat("s-1", "Fix the sidebar"), coderChat("s-2", "Ship it")],
      undefined,
      PROJECT,
    );
    await renderProjectSidebar("s-1");

    fireEvent.click(rowLink("Fix the sidebar"), { ctrlKey: true });
    fireEvent.click(rowLink("Ship it"), { ctrlKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Delete 2 selected chats" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));

    // Both rows stay, greyed, until the server has removed them.
    await waitFor(() => expect(rowOf("Ship it")).toHaveAttribute("aria-busy", "true"));
    expect(rowOf("Fix the sidebar")).toHaveAttribute("aria-busy", "true");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/chat/sessions/delete",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ ids: ["s-1", "s-2"] }),
      }),
    );
    // The open chat is on its way out with them, so the project page takes over.
    expect(routerMock.push).toHaveBeenCalledWith("/dashboard/coder/project-1");
  });
});

describe("SessionSidebar row dates", () => {
  it("reads a chat stamped a moment ahead of the clock as today", async () => {
    const ahead = new Date(NOW + 2000).toISOString();
    mockSessions([
      { ...session("s-new", "Brand new chat", 0), updatedAt: ahead, lastActivityAt: ahead },
    ]);

    render(<SessionSidebar />);

    expect(await screen.findByText("Brand new chat")).toBeInTheDocument();
    expect(screen.getByText("Today")).toBeInTheDocument();
    expect(screen.queryByText("-1 days ago")).not.toBeInTheDocument();
  });
});

describe("SessionSidebar subagents", () => {
  /** A parent chat with two children, and a delete that takes them both. */
  function mockParentWithChildren() {
    let deleted = false;
    const deletes: string[][] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === "/api/chat/sessions/s-parent/subagents") {
          return new Response(
            JSON.stringify({
              subagents: deleted
                ? []
                : [
                    {
                      id: "c-1",
                      title: "Check the lock order",
                      role: "scout",
                      roleLabel: "Scout",
                      status: "idle",
                      activeToolName: null,
                      messageCount: 2,
                      lastActivityAt: iso(0.1),
                      href: "/dashboard/chat/c-1",
                    },
                    {
                      id: "c-2",
                      title: "Run the tests",
                      role: "worker",
                      roleLabel: "Worker",
                      status: "idle",
                      activeToolName: null,
                      messageCount: 2,
                      lastActivityAt: iso(0.1),
                      href: "/dashboard/chat/c-2",
                    },
                  ],
            }),
            { status: 200 },
          );
        }
        if (url === "/api/chat/sessions/delete") {
          deletes.push((JSON.parse(String(init?.body)) as { ids: string[] }).ids);
          deleted = true;
          return new Response(JSON.stringify({ queued: ["c-1", "c-2"], failed: [] }), {
            status: 200,
          });
        }
        return new Response(
          JSON.stringify({
            project: null,
            sessions: [
              { ...session("s-parent", "Parent chat", 0.2), subagentCount: deleted ? 0 : 2 },
              session("s-other", "Other chat", 0.1),
            ],
          }),
          { status: 200 },
        );
      }),
    );

    return deletes;
  }

  it("removes every child from the chat's own row menu", async () => {
    const deletes = mockParentWithChildren();
    render(<SessionSidebar />);
    await screen.findByText("Parent chat");

    await revealRowActions("Parent chat");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete 2 subagents" }));

    // The box names what goes before anything does.
    expect(await screen.findByText("Delete 2 subagents?")).toBeInTheDocument();
    expect(deletes).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(deletes).toEqual([["c-1", "c-2"]]));
    // The fold goes with the children, rather than folding an empty list.
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /subagents/i })).not.toBeInTheDocument(),
    );
  });

  it("gains the fold when the open chat starts a child", async () => {
    // The list knows of no children until the transcript announces one.
    let reads = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        reads += 1;
        return new Response(
          JSON.stringify({
            project: null,
            sessions: [
              { ...session("s-parent", "Parent chat", 0.2), subagentCount: reads > 1 ? 1 : 0 },
            ],
          }),
          { status: 200 },
        );
      }),
    );

    render(<SessionSidebar />);
    await screen.findByText("Parent chat");
    expect(screen.queryByRole("button", { name: /subagents/i })).not.toBeInTheDocument();

    await act(async () => {
      broadcastChatsChanged();
    });

    expect(await screen.findByRole("button", { name: "Show 1 subagent" })).toBeInTheDocument();
  });

  it("offers nothing of it to an account without the feature", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              project: null,
              sessions: [{ ...session("s-parent", "Parent chat", 0.2), subagentCount: 2 }],
            }),
            { status: 200 },
          ),
      ),
    );

    render(
      <FeaturesProvider features={{ ...defaultFeatures(), subagents: false }}>
        <SessionSidebar />
      </FeaturesProvider>,
    );
    await screen.findByText("Parent chat");

    await revealRowActions("Parent chat");
    expect(screen.queryByRole("menuitem", { name: /subagent/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /subagents/i })).not.toBeInTheDocument();
  });

  it("leaves a plain chat without the option", async () => {
    mockSessions();

    render(<SessionSidebar />);
    await screen.findByText("Fresh chat");

    await revealRowActions("Fresh chat");
    expect(screen.getByRole("menuitem", { name: "Delete chat" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /Delete .* subagent/i })).not.toBeInTheDocument();
  });
});
