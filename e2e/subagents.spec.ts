import { test, expect, type BrowserContext, type Page } from "@playwright/test";

import { mockSubagents, subagentFixtures, type SubagentFixture } from "./subagent-mocks";
import {
  DESKTOP_VIEWPORT,
  VIEWPORTS,
  createChatSession,
  discardChatSessions,
  gotoAndSettle,
  sessionContext,
} from "./utils";

const SUBAGENTS = { subagents: subagentFixtures(null) };

/**
 * Subagents, as the app shows them.
 *
 * A child is a chat of its own, so the two places it appears are the list under
 * the chat that started it and the card the call left in that chat. The chat and
 * subagent APIs are stubbed: this measures the transcript and the list, and
 * running a real child costs a model.
 */

const PARENT_ID = "e2e-parent-chat";

/** The list the sidebar reads: one chat with two children, one without. */
const CHAT_LIST = {
  project: null,
  sessions: [
    {
      id: PARENT_ID,
      title: "Fix the worktree lock",
      temporary: false,
      pinned: false,
      messageCount: 6,
      watcherCount: 0,
      subagentCount: 2,
      isGenerating: true,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:05:00.000Z",
      lastActivityAt: "2026-01-01T00:05:00.000Z",
    },
    {
      id: "e2e-plain-chat",
      title: "Refactor the auth flow",
      temporary: false,
      pinned: false,
      messageCount: 3,
      watcherCount: 0,
      subagentCount: 0,
      isGenerating: false,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:04:00.000Z",
      lastActivityAt: "2026-01-01T00:04:00.000Z",
    },
  ],
};

/** The report a finished subagent call leaves in the transcript. */
const SUBAGENT_CALL = {
  id: "e2e-subagent-call",
  name: "subagent",
  status: "completed",
  args: { role: "scout", task: "Check the lock order" },
  result: `Scout "Swift Otter" replied:\n\nThe lock is taken in startRun, then again in saveTurn.\n${JSON.stringify(
    {
      _saaleSubagentMeta: {
        type: "subagent",
        role: "scout",
        roleLabel: "Scout",
        sessionId: "e2e-child-a",
        name: "Swift Otter",
        title: "Check the lock order",
        href: "/dashboard/chat/e2e-child-a",
        reply: "The lock is taken in startRun, then again in saveTurn.",
      },
    },
  )}`,
};

const TRANSCRIPT = [
  {
    id: "e2e-m1",
    role: "user",
    content: "Have a scout look at the lock order.",
    createdAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "e2e-m2",
    role: "assistant",
    content: "I sent a scout.",
    createdAt: "2026-01-01T00:01:00.000Z",
    toolCalls: [SUBAGENT_CALL],
  },
];

/** The chat list, and the children of the one chat that started any. */
async function mockChatList(page: Page) {
  await page.route(/\/api\/chat\/sessions(\?.*)?$/, (route) => route.fulfill({ json: CHAT_LIST }));
  await mockSubagents(page, PARENT_ID, SUBAGENTS.subagents);
}

/** A real chat, with the transcript that holds the subagent call stubbed. */
async function mockTranscript(
  page: Page,
  sessionId: string,
  options: { subagentOf?: { id: string; title: string; href: string; role: string } } = {},
) {
  await page.route(new RegExp(`/api/chat/sessions/${sessionId}/messages`), (route) =>
    route.fulfill({
      json: {
        messages: TRANSCRIPT,
        hasEarlier: false,
        queuedMessages: [],
        session: {
          title: "Fix the worktree lock",
          subagentOf: options.subagentOf ?? null,
          isOwner: true,
          canManage: true,
          fileTarget: "user",
        },
      },
    }),
  );
  await page.route(new RegExp(`/api/chat/sessions/${sessionId}/stream`), (route) =>
    route.fulfill({ status: 200, contentType: "text/event-stream", body: "" }),
  );
}

/** The toggle under a chat row that folds its children in and out. */
function subagentToggle(page: Page) {
  return page.getByRole("button", { name: /show 2 subagents/i }).first();
}

test.describe("subagents in the chat list", () => {
  for (const viewport of [...VIEWPORTS, DESKTOP_VIEWPORT]) {
    test(`fold under the chat that started them @ ${viewport.name}`, async ({ browser }) => {
      const context = await sessionContext(browser, {
        viewport: { width: viewport.width, height: viewport.height },
      });
      const page = await context.newPage();
      try {
        await mockChatList(page);
        await gotoAndSettle(page, "/dashboard/chat", { quietNetwork: true });

        // The chat itself is still an ordinary row, with a way into its children.
        await expect(page.getByRole("link", { name: /Fix the worktree lock/ })).toBeVisible();
        await expect(subagentToggle(page)).toBeVisible();

        // Nothing is read until the fold is opened.
        await subagentToggle(page).click();
        const scout = page.getByRole("link", { name: /Check the lock order/ });
        await expect(scout).toBeVisible();
        await expect(scout).toHaveAttribute("href", "/dashboard/chat/e2e-child-a");
        await expect(page.getByRole("link", { name: /Run the test suite/ })).toBeVisible();
        // Each child is named, so one can be pointed at without reading the task.
        await expect(page.getByText(/Swift Otter/)).toBeVisible();
        await expect(page.getByText(/Clever Bison/)).toBeVisible();
        // A child sitting on an approval card says so, instead of looking busy.
        await expect(page.getByText("needs you")).toBeVisible();

        // The fold closes again, and the children leave with it.
        await page
          .getByRole("button", { name: /hide 2 subagents/i })
          .first()
          .click();
        await expect(scout).toHaveCount(0);

        // A row two levels in must not push the shell sideways on a phone.
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        ).toBe(true);
        expect(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth)).toBe(
          true,
        );
      } finally {
        await context.close();
      }
    });
  }
});

test.describe("the subagent card", () => {
  let sessionId = "";
  let context: BrowserContext;
  let page: Page;

  test.beforeEach(async ({ browser, request }) => {
    sessionId = await createChatSession(request, "e2e subagent card");
    context = await sessionContext(browser, { viewport: { width: 1280, height: 800 } });
    page = await context.newPage();
    await mockTranscript(page, sessionId);
  });

  test.afterEach(async ({ request }) => {
    await context.close();
    await discardChatSessions(request, sessionId ? [sessionId] : []);
  });

  test("names the child, keeps its report and opens its chat", async () => {
    await gotoAndSettle(page, `/dashboard/chat/${sessionId}`);

    // A turn's calls fold into one row until it is opened.
    await page.getByRole("button", { name: /used 1 tool/i }).click();

    await expect(page.getByText('Scout "Swift Otter"')).toBeVisible();
    await expect(page.getByText("Check the lock order").first()).toBeVisible();
    await expect(
      page.getByText("The lock is taken in startRun, then again in saveTurn."),
    ).toBeVisible();

    const open = page.getByRole("link", { name: "Open chat" });
    await expect(open).toBeVisible();
    await expect(open).toHaveAttribute("href", "/dashboard/chat/e2e-child-a");

    // The card is part of the turn, not something that pushes the page sideways.
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  });
});

test.describe("a subagent's own chat", () => {
  let sessionId = "";
  let context: BrowserContext;
  let page: Page;

  test.beforeEach(async ({ browser, request }) => {
    sessionId = await createChatSession(request, "e2e child chat");
    context = await sessionContext(browser, { viewport: { width: 1280, height: 800 } });
    page = await context.newPage();
  });

  test.afterEach(async ({ request }) => {
    await context.close();
    await discardChatSessions(request, sessionId ? [sessionId] : []);
  });

  test("says which chat asked for it, and links back", async () => {
    await mockTranscript(page, sessionId, {
      subagentOf: {
        id: PARENT_ID,
        title: "Fix the worktree lock",
        href: `/dashboard/chat/${PARENT_ID}`,
        role: "scout",
      },
    });

    await gotoAndSettle(page, `/dashboard/chat/${sessionId}`);

    const back = page.getByRole("link", {
      name: /Scout subagent\. Started by Fix the worktree lock/,
    });
    await expect(back).toBeVisible();
    await expect(back).toHaveAttribute("href", `/dashboard/chat/${PARENT_ID}`);
  });
});

/** The chat list, with the parent's fold counting the children it has left. */
async function mockDeletableList(page: Page, children: SubagentFixture[]) {
  await page.route(/\/api\/chat\/sessions(\?.*)?$/, (route) =>
    route.fulfill({
      json: {
        ...CHAT_LIST,
        sessions: CHAT_LIST.sessions.map((chat) =>
          chat.id === PARENT_ID ? { ...chat, subagentCount: children.length } : chat,
        ),
      },
    }),
  );
  await mockSubagents(page, PARENT_ID, children);
}

/** The deletes the page asked for, and the children they took off the server. */
async function mockDeletes(page: Page, children: SubagentFixture[]): Promise<string[][]> {
  const deletes: string[][] = [];
  await page.route(/\/api\/chat\/sessions\/delete$/, async (route) => {
    const { ids } = route.request().postDataJSON() as { ids: string[] };
    deletes.push(ids);
    for (const id of ids) {
      const index = children.findIndex((child) => child.id === id);
      if (index >= 0) children.splice(index, 1);
    }
    await route.fulfill({ json: { queued: ids, failed: [] } });
  });
  return deletes;
}

test.describe("removing subagents", () => {
  test("a child goes from its own row menu", async ({ browser }) => {
    const context = await sessionContext(browser, { viewport: DESKTOP_VIEWPORT });
    const page = await context.newPage();
    const children = subagentFixtures(null);
    try {
      await mockDeletableList(page, children);
      const deletes = await mockDeletes(page, children);
      await gotoAndSettle(page, "/dashboard/chat", { quietNetwork: true });

      await subagentToggle(page).click();
      await expect(page.getByRole("link", { name: /Check the lock order/ })).toBeVisible();

      await page.getByRole("button", { name: "Actions for Check the lock order" }).click();
      await page.getByRole("menuitem", { name: "Delete subagent" }).click();

      // The row menu is the ask, the box is the confirmation.
      await expect(page.getByRole("alertdialog")).toContainText("Delete 1 subagent?");
      await page.getByRole("button", { name: "Delete", exact: true }).click();

      await expect.poll(() => deletes).toEqual([["e2e-child-a"]]);
      await expect(page.getByRole("link", { name: /Check the lock order/ })).toHaveCount(0);
      await expect(page.getByRole("link", { name: /Run the test suite/ })).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test("the chat's own menu removes all of them", async ({ browser }) => {
    const context = await sessionContext(browser, { viewport: DESKTOP_VIEWPORT });
    const page = await context.newPage();
    const children = subagentFixtures(null);
    try {
      await mockDeletableList(page, children);
      const deletes = await mockDeletes(page, children);
      await gotoAndSettle(page, "/dashboard/chat", { quietNetwork: true });

      await page.getByRole("button", { name: "Actions for Fix the worktree lock" }).click();
      await page.getByRole("menuitem", { name: "Delete 2 subagents" }).click();

      await expect(page.getByRole("alertdialog")).toContainText("Delete 2 subagents?");
      await page.getByRole("button", { name: "Delete", exact: true }).click();

      await expect.poll(() => deletes).toEqual([["e2e-child-a", "e2e-child-b"]]);
      // The fold goes with the children, rather than folding an empty list.
      await expect(subagentToggle(page)).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});

/** One SSE frame, in the wire format the server writes. */
function sse(id: number, event: string, data: unknown): string {
  return `id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/** A turn that starts a child while the chat is open. */
function liveSubagentTurn(turnId: string): string {
  const meta = {
    type: "subagent",
    role: "scout",
    roleLabel: "Scout",
    sessionId: "e2e-live-child",
    name: "Swift Otter",
    title: "Check the lock order",
    href: "/dashboard/chat/e2e-live-child",
    reply: "",
  };

  return [
    sse(1, "turn_start", { turnId, startedAt: new Date().toISOString() }),
    sse(2, "tool_start", {
      turnId,
      toolCallId: "e2e-live-call",
      toolName: "subagent",
      args: { role: "scout", task: "Check the lock order" },
    }),
    sse(3, "tool_end", {
      turnId,
      toolCallId: "e2e-live-call",
      toolName: "subagent",
      result: `Scout "Swift Otter" is working.\n${JSON.stringify({ _saaleSubagentMeta: meta })}`,
    }),
  ].join("");
}

test.describe("a child started mid-run", () => {
  let sessionId = "";
  let context: BrowserContext;
  let page: Page;

  test.beforeEach(async ({ browser, request }) => {
    sessionId = await createChatSession(request, "e2e live subagent");
    context = await sessionContext(browser, { viewport: DESKTOP_VIEWPORT });
    page = await context.newPage();
  });

  test.afterEach(async ({ request }) => {
    await context.close();
    await discardChatSessions(request, sessionId ? [sessionId] : []);
  });

  test("reaches the sidebar without a reload", async () => {
    // Opening a chat costs the list two reads: its own, and the one the title
    // arriving causes. The child exists from the third, which only the run's
    // own announcement can cause.
    let reads = 0;
    await page.route(/\/api\/chat\/sessions(\?.*)?$/, (route) => {
      reads += 1;
      return route.fulfill({
        json: {
          project: null,
          sessions: [
            {
              id: sessionId,
              title: "A chat the model works in",
              temporary: false,
              pinned: false,
              messageCount: 2,
              watcherCount: 0,
              subagentCount: reads > 2 ? 1 : 0,
              isGenerating: true,
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:05:00.000Z",
              lastActivityAt: "2026-01-01T00:05:00.000Z",
            },
          ],
        },
      });
    });

    await page.route(new RegExp(`/api/chat/sessions/${sessionId}/messages`), (route) =>
      route.fulfill({
        json: {
          messages: [],
          queuedMessages: [],
          session: {
            title: "A chat the model works in",
            isOwner: true,
            canManage: true,
            fileTarget: "user",
          },
        },
      }),
    );

    // One connection carries the run; the reconnects the ended body causes get
    // nothing, so nothing is replayed on top of it.
    let served = false;
    await page.route(new RegExp(`/api/chat/sessions/${sessionId}/stream`), (route) => {
      if (served) {
        void route.fulfill({ status: 200, contentType: "text/event-stream", body: "" });
        return;
      }
      served = true;
      void route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        headers: { "Cache-Control": "no-cache", "X-Accel-Buffering": "no" },
        body: liveSubagentTurn("turn-live"),
      });
    });

    await gotoAndSettle(page, `/dashboard/chat/${sessionId}`);

    // Nothing was clicked in the list, and nothing there knew about the child.
    await expect(page.getByRole("button", { name: /subagents/i })).toHaveCount(0);

    // The transcript that saw the call is what tells the list.
    await expect(page.getByRole("button", { name: "Show 1 subagent" })).toBeVisible();
  });
});

test.describe("a subagent's approval card", () => {
  let sessionId = "";
  let context: BrowserContext;
  let page: Page;

  const CHILD_ID = "e2e-approval-child";
  const TOOL_CALL_ID = "e2e-child-call";

  test.beforeEach(async ({ browser, request }) => {
    sessionId = await createChatSession(request, "e2e subagent approval");
    context = await sessionContext(browser, { viewport: DESKTOP_VIEWPORT });
    page = await context.newPage();
  });

  test.afterEach(async ({ request }) => {
    await context.close();
    await discardChatSessions(request, sessionId ? [sessionId] : []);
  });

  test("stays in the parent chat and answers the child's call", async () => {
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const approval = {
      toolCallId: TOOL_CALL_ID,
      toolName: "bash",
      sessionId: CHILD_ID,
      args: { command: "npm test" },
      summary: "Run the test suite",
      expiresAt,
    };

    await page.route(new RegExp(`/api/chat/sessions/${sessionId}/messages`), (route) =>
      route.fulfill({
        json: {
          messages: TRANSCRIPT,
          hasEarlier: false,
          queuedMessages: [],
          session: {
            title: "Parent chat",
            isOwner: true,
            canManage: true,
            fileTarget: "user",
          },
        },
      }),
    );

    let served = false;
    await page.route(new RegExp(`/api/chat/sessions/${sessionId}/stream`), (route) => {
      if (served) {
        void route.fulfill({ status: 200, contentType: "text/event-stream", body: "" });
        return;
      }
      served = true;
      void route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        headers: { "Cache-Control": "no-cache", "X-Accel-Buffering": "no" },
        body: [
          // The parent is idle when the child asks, and a parent run ends
          // again before the question is answered.
          sse(1, "approvals_snapshot", { approvals: [] }),
          sse(2, "done", {}),
          sse(3, "tool_approval_request", approval),
          sse(4, "done", {}),
        ].join(""),
      });
    });

    const answers: Array<{ path: string; body: unknown }> = [];
    await page.route(/\/api\/chat\/sessions\/[^/]+\/approve-tool$/, async (route) => {
      answers.push({
        path: new URL(route.request().url()).pathname,
        body: route.request().postDataJSON(),
      });
      await route.fulfill({ json: { ok: true } });
    });

    await gotoAndSettle(page, `/dashboard/chat/${sessionId}`);

    // The card is shown in the chat that started the child, says whose it is,
    // and survives the parent's own `done`.
    await expect(page.getByText("Awaiting approval")).toBeVisible();
    await expect(page.getByText(/asked for this in its own chat/)).toBeVisible();
    expect(await page.getByLabel("Stop generating").count()).toBe(0);

    await page.getByRole("button", { name: "Approve", exact: true }).click();

    await expect
      .poll(() => answers)
      .toEqual([
        {
          path: `/api/chat/sessions/${CHILD_ID}/approve-tool`,
          body: { toolCallId: TOOL_CALL_ID, approved: true },
        },
      ]);
  });
});
