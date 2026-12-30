import { test, expect, type Page } from "@playwright/test";

import { gotoAndSettle, sessionContext, VIEWPORTS } from "./utils";
import {
  BRANCH,
  CHAT_ID,
  CHAT_SESSION,
  DIFF,
  PREVIEW_URL,
  NOW,
  STATUS,
  PROJECT,
  PROJECT_ID,
  WORKTREE,
  mockCoder,
  openCoder,
} from "./coder-mocks";

/**
 * The coder panel's UI contract.
 *
 * The API is stubbed here: a real project needs a sandbox container with git
 * and a model provider, which the guardrail run does not have. What this suite
 * does prove is the part a unit test cannot: the three-column chat page, the
 * worktree panel over a status response, the file browser rooted at a worktree,
 * and the delete flow that has to keep the chat when git refuses.
 */

/** Two projects of the same kind, for the drag-to-reorder test. */
const DRAG_PROJECT_A = {
  id: "e2e-drag-project-a",
  name: "Drag target A",
  slug: "drag-target-a",
  repoPath: "projects/drag-target-a",
  defaultBranch: "main",
  kind: "code",
  chatMode: "worktree",
  worktreeCount: 1,
  chatCount: 0,
  lastActivityAt: NOW,
  chats: [],
};
const DRAG_PROJECT_B = {
  id: "e2e-drag-project-b",
  name: "Drag target B",
  slug: "drag-target-b",
  repoPath: "projects/drag-target-b",
  defaultBranch: "main",
  kind: "code",
  chatMode: "worktree",
  worktreeCount: 1,
  chatCount: 1,
  lastActivityAt: NOW,
  chats: [],
};

/**
 * The copy of an element that is on screen.
 *
 * The app shell renders the page once per shell and hides one with CSS, so
 * every locator matches twice.
 */
function shown(page: Page, selector: string) {
  return page.locator(`${selector}:visible`).first();
}

/** The on-screen copy of an element found by its text. */
function shownText(page: Page, text: string) {
  return page.locator(`text=${text}`).filter({ visible: true }).first();
}

/**
 * Register the route for two same-kind projects, then reload so it wins over
 * the shared one (later routes take precedence). Returns a handle that fills
 * in once the page PATCHes.
 */
async function withTwoProjects(page: Page) {
  const state: { value: { orderedIds?: string[] } | null } = { value: null };
  await page.route(/\/api\/coder\/projects$/, (route) => {
    if (route.request().method() === "PATCH") {
      state.value = JSON.parse(route.request().postData() ?? "{}") as { orderedIds?: string[] };
      return route.fulfill({ status: 204, body: "" });
    }
    return route.fulfill({ json: { projects: [DRAG_PROJECT_A, DRAG_PROJECT_B] } });
  });
  await page.goto("/dashboard/coder");
  return state;
}

test.describe("coder panel", () => {
  test("names the kind and the folder of every project on the index", async ({ browser }) => {
    const { context, page } = await openCoder(browser, "/dashboard/coder");
    const row = page.locator('[data-slot="project-row"]').first();
    await expect(row).toBeVisible();
    await expect(row).toContainText(PROJECT.name);
    await expect(row).toContainText(PROJECT.repoPath);
    await expect(row).toContainText("2 chats");
    // The project's kind is the section it sits in.
    await expect(page.getByRole("heading", { name: "Code" })).toBeVisible();
    await context.close();
  });

  test("drags a project onto another of the same kind and persists the order", async ({
    browser,
  }) => {
    const { context, page } = await openCoder(browser, "/dashboard/coder");
    const patched = await withTwoProjects(page);

    const rows = page.locator('[data-slot="project-row"]');
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText(DRAG_PROJECT_A.name);
    await expect(rows.nth(1)).toContainText(DRAG_PROJECT_B.name);

    await rows.nth(0).dragTo(rows.nth(1));

    await expect(rows.first()).toContainText(DRAG_PROJECT_B.name);
    await expect(rows.nth(1)).toContainText(DRAG_PROJECT_A.name);
    await expect
      .poll(() => patched.value?.orderedIds)
      .toEqual([DRAG_PROJECT_B.id, DRAG_PROJECT_A.id]);

    await context.close();
  });

  test("reorders a project with the row's move buttons", async ({ browser }) => {
    const phone = VIEWPORTS[0]!;
    const { context, page } = await openCoder(
      browser,
      "/dashboard/coder",
      {},
      { viewport: { width: phone.width, height: phone.height }, hasTouch: true },
    );
    const patched = await withTwoProjects(page);

    const rows = page.locator('[data-slot="project-row"]');
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText(DRAG_PROJECT_A.name);

    await page.getByRole("button", { name: `Move ${DRAG_PROJECT_B.name} up` }).click();

    await expect(rows.first()).toContainText(DRAG_PROJECT_B.name);
    await expect(rows.nth(1)).toContainText(DRAG_PROJECT_A.name);
    await expect
      .poll(() => patched.value?.orderedIds)
      .toEqual([DRAG_PROJECT_B.id, DRAG_PROJECT_A.id]);

    await context.close();
  });

  test("opens a project from its row", async ({ browser }) => {
    const { context, page } = await openCoder(browser, "/dashboard/coder");
    const row = page.locator('[data-slot="project-row"]').first();
    await expect(row).toBeVisible();

    // The row's own link covers it, so a tap anywhere on the line opens it.
    await row.getByRole("link", { name: PROJECT.name }).click();
    await expect(page).toHaveURL(new RegExp(`/dashboard/coder/${PROJECT_ID}$`));
    // The project page: its chat list beside what the project is doing.
    await expect(shown(page, '[data-slot="session-row"]')).toContainText(CHAT_SESSION.title);
    await context.close();
  });

  test("gives a phone the row's whole width to tap", async ({ browser }) => {
    const phone = VIEWPORTS[0]!;
    const { context, page } = await openCoder(
      browser,
      "/dashboard/coder",
      {},
      { viewport: { width: phone.width, height: phone.height }, hasTouch: true },
    );
    const row = page.locator('[data-slot="project-row"]').first();
    await expect(row).toBeVisible();

    const geometry = (await row.evaluate((el) => {
      const rowBox = el.getBoundingClientRect();
      const menuBox = el
        .querySelector('button[aria-label^="Actions for"]')!
        .getBoundingClientRect();
      return {
        row: { right: rowBox.right, top: rowBox.top, bottom: rowBox.bottom },
        menu: { right: menuBox.right },
      };
    })) as { row: { right: number; top: number; bottom: number }; menu: { right: number } };

    // The row's menu sits at the line's trailing end, past the title, near
    // enough the edge to be a thumb's target.
    expect(geometry.row.right - geometry.menu.right).toBeLessThanOrEqual(48);

    // A tap on the row's padding, away from the menu, opens the project.
    const middle = (geometry.row.top + geometry.row.bottom) / 2;
    await page.touchscreen.tap(40, middle);
    await expect(page).toHaveURL(new RegExp(`/dashboard/coder/${PROJECT_ID}$`));

    await context.close();
  });

  test("says what the project is doing beside its chats", async ({ browser }) => {
    const { context, page } = await openCoder(browser, `/dashboard/coder/${PROJECT_ID}`);
    await expect(page.getByText(/2 ahead · 0 behind/)).toBeVisible();
    await expect(page.getByText("One commit")).toBeVisible();
    await context.close();
  });

  test("turns a tool category on for a project's chats", async ({ browser }) => {
    const { context, page } = await openCoder(browser, "/dashboard/coder");
    const patched: Array<Record<string, unknown>> = [];
    await page.route(new RegExp(`/api/coder/projects/${PROJECT_ID}$`), (route) => {
      if (route.request().method() !== "PATCH") return route.fallback();
      patched.push(route.request().postDataJSON() as Record<string, unknown>);
      return route.fulfill({ json: { project: { ...PROJECT, toolConfig: { email: true } } } });
    });

    await page.locator('[aria-label^="Actions for"]:visible').first().click();
    await page.getByRole("menuitem", { name: "Project settings" }).click();
    await page.locator('[role="tab"]:visible', { hasText: "Tools" }).first().click();

    // A coder chat starts without the app's own tools, so the switch is off.
    const email = page.locator('[role="switch"][aria-label="Email"]:visible').first();
    await expect(email).not.toBeChecked();
    await email.click();
    await page.locator("button:visible", { hasText: "Save" }).first().click();

    await expect.poll(() => patched.length).toBe(1);
    expect(patched[0]?.toolConfig).toEqual({ email: true });
    await context.close();
  });

  test("opens a project's chat from its project page", async ({ browser }) => {
    const { context, page } = await openCoder(browser, `/dashboard/coder/${PROJECT_ID}`);
    const row = shown(page, '[data-slot="session-row"]');
    await expect(row).toContainText(CHAT_SESSION.title);
    // The branch is what tells two chats of one project apart.
    await expect(row).toContainText(BRANCH);

    await row.locator("a").first().click();

    await expect(page).toHaveURL(new RegExp(`/dashboard/coder/${PROJECT_ID}/${CHAT_ID}$`));
    // The chat itself, not just its URL: its worktree panel is beside it.
    await expect(
      shown(page, '[role="separator"][aria-label="Resize the worktree panel"]'),
    ).toBeVisible();

    await context.close();
  });

  test("shows the branch, the changed files and a diff of the one that is open", async ({
    browser,
  }) => {
    const { context, page } = await openCoder(browser, `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`);
    await expect(page.getByText(BRANCH, { exact: false }).first()).toBeVisible();
    await expect(page.getByText("notes.md", { exact: false }).first()).toBeVisible();

    await page.getByText("notes.md", { exact: false }).first().click();
    await expect(page.getByText("+added line", { exact: false })).toBeVisible();
    await expect(page.getByText("-removed line", { exact: false })).toBeVisible();

    await context.close();
  });

  test("pages a long change list and reads a diff only for the file that is open", async ({
    browser,
  }) => {
    const diffs: string[] = [];
    const changes = Array.from({ length: 130 }, (_, index) => ({
      path: `generated/file-${index}.ts`,
      originalPath: null,
      added: 1,
      deleted: 0,
      staged: false,
      unstaged: true,
      untracked: false,
      conflicted: false,
    }));
    const { context, page } = await openCoder(
      browser,
      `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`,
      {
        status: { changes },
      },
    );
    // Registered after the panel has loaded, so a diff request is a real one.
    await page.route(new RegExp(`/api/coder/sessions/[^/]+/diff\\?`), (route) => {
      diffs.push(route.request().url());
      return route.fulfill({ json: { diff: DIFF } });
    });

    // A worktree missing its .gitignore lists thousands of paths; the panel
    // mounts a page of them and offers the rest.
    await expect(shown(page, 'button:has-text("Show 30 more")')).toBeVisible();
    await expect(page.locator('button:has-text("file-120.ts")')).toHaveCount(0);
    expect(diffs).toHaveLength(0);

    await shown(page, 'button:has-text("Show 30 more")').click();
    await expect(shown(page, 'button:has-text("file-129.ts")')).toBeVisible();

    await shown(page, 'button:has-text("file-120.ts")').click();
    await expect(shownText(page, "+added line")).toBeVisible();
    expect(diffs).toHaveLength(1);

    await context.close();
  });

  test("widens the worktree panel by dragging its edge and remembers the width", async ({
    browser,
  }) => {
    // Room for the panel to grow into: the chat keeps its own width beside it.
    const { context, page } = await openCoder(
      browser,
      `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`,
      {},
      { viewport: { width: 1600, height: 900 } },
    );
    const handle = shown(page, '[role="separator"][aria-label="Resize the worktree panel"]');
    const panel = shown(page, '[role="tab"][aria-label="Project"]');

    const before = (await handle.boundingBox())!;
    await page.mouse.move(before.x + before.width / 2, before.y + 200);
    await page.mouse.down();
    // The handle is the panel's left edge: pulling it left widens the panel.
    await page.mouse.move(before.x - 200, before.y + 200, { steps: 10 });
    await page.mouse.up();

    const after = (await handle.boundingBox())!;
    expect(before.x - after.x).toBeGreaterThan(100);
    await expect(panel).toBeVisible();

    // The width is the browser's, not the server's: a reload keeps it.
    const handleX = after.x;
    await page.reload({ waitUntil: "domcontentloaded" });
    const handleAfterReload = shown(
      page,
      '[role="separator"][aria-label="Resize the worktree panel"]',
    );
    await expect(handleAfterReload).toBeVisible();
    // The width arrives with the effect that reads it, a frame after paint.
    await expect
      .poll(async () => (await handleAfterReload.boundingBox())?.x ?? 0)
      .toBeLessThan(handleX + 4);

    await context.close();
  });

  test("keeps one panel, the worktree's, beside the chat", async ({ browser }) => {
    // Wide enough for a plain chat's panel to fit beside the worktree's: the
    // room it would take is what made a second one show up here.
    const { context, page } = await openCoder(
      browser,
      `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`,
      {},
      { viewport: { width: 1600, height: 900 } },
    );

    // The plain chat's own panel has no business here: its rails and tabs
    // belong to a chat that has no checkout to show.
    await expect(page.locator('[data-slot="session-panel"]:visible')).toHaveCount(1);
    await expect(page.locator('[data-slot="session-panel-rail"]:visible')).toHaveCount(0);
    await expect(
      shown(page, '[role="separator"][aria-label="Resize the worktree panel"]'),
    ).toBeVisible();

    await context.close();
  });

  test("puts the worktree panel away to its rail and keeps it away", async ({ browser }) => {
    const { context, page } = await openCoder(browser, `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`);
    const handle = () =>
      page.locator('[role="separator"][aria-label="Resize the worktree panel"]:visible');
    await expect(handle()).toBeVisible();

    await page.getByRole("button", { name: "Hide the worktree panel" }).click();
    await expect(handle()).toBeHidden();
    // The rail stays, so the panel keeps an edge on screen with its tabs in it.
    const rail = page.locator('[data-slot="session-panel-rail"]:visible');
    await expect(rail.getByRole("button", { name: "Project" })).toBeVisible();
    expect((await rail.boundingBox())!.width).toBeLessThan(60);
    // The chat takes the room back.
    const wide = await shown(page, '[data-slot="chat-drop-zone"]').boundingBox();
    await page.getByRole("button", { name: "Show the worktree panel" }).click();
    await expect(handle()).toBeVisible();
    const narrow = await shown(page, '[data-slot="chat-drop-zone"]').boundingBox();
    expect(wide!.width).toBeGreaterThan(narrow!.width + 100);

    // What the user chose survives a reload.
    await page.getByRole("button", { name: "Hide the worktree panel" }).click();
    await expect(handle()).toBeHidden();
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByRole("button", { name: "Show the worktree panel" })).toBeVisible();
    await expect(handle()).toBeHidden();

    await context.close();
  });

  test("keeps the panel's hide control on screen when the window loses its room", async ({
    browser,
  }) => {
    const { context, page } = await openCoder(
      browser,
      `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`,
      {},
      { viewport: { width: 1600, height: 900 } },
    );
    const handle = shown(page, '[role="separator"][aria-label="Resize the worktree panel"]');
    const before = (await handle.boundingBox())!;
    await page.mouse.move(before.x + before.width / 2, before.y + 200);
    await page.mouse.down();
    await page.mouse.move(before.x - 600, before.y + 200, { steps: 10 });
    await page.mouse.up();

    // The width is the browser's, so a narrower window arrives with the panel
    // still asking for it. The column gives way instead of leaving the screen.
    const hide = page.getByRole("button", { name: "Hide the worktree panel" });
    for (const width of [1200, 1024]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(hide).toBeInViewport();
    }
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);

    // Reachable means usable: the control still puts the panel away.
    await hide.click();
    await expect(page.locator('[data-slot="session-panel-rail"]:visible')).toBeVisible();
    await context.close();
  });

  test("widens the worktree panel past its usual ceiling on an ultrawide", async ({ browser }) => {
    const { context, page } = await openCoder(
      browser,
      `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`,
      {},
      { viewport: { width: 2560, height: 1200 } },
    );
    const handle = shown(page, '[role="separator"][aria-label="Resize the worktree panel"]');
    const before = (await handle.boundingBox())!;

    await page.mouse.move(before.x + before.width / 2, before.y + 200);
    await page.mouse.down();
    await page.mouse.move(before.x - 700, before.y + 200, { steps: 10 });
    await page.mouse.up();

    // The pull is 700, and the panel used to stop after 400 of it, at a fixed
    // 720 of width.
    const after = (await handle.boundingBox())!;
    expect(before.x - after.x).toBeGreaterThan(620);

    // The chat keeps a column of its own beside it.
    await expect(shownText(page, "Project")).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);

    await context.close();
  });

  test("commits what is staged, saying so first", async ({ browser }) => {
    const sent: unknown[] = [];
    const { context, page } = await openCoder(browser, `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`);
    await page.route(new RegExp(`/api/coder/sessions/[^/]+/git$`), async (route) => {
      sent.push(route.request().postDataJSON());
      await route.fulfill({ json: { ok: true, output: "" } });
    });

    await shown(page, 'button:has-text("Commit…")').click();
    await shown(page, 'textarea[aria-label="Commit message"]').fill("add the panel's git actions");
    await page.locator('[role="dialog"]:visible button:has-text("Commit")').last().click();

    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toEqual({
      action: "commit",
      message: "add the panel's git actions",
      amend: false,
      push: false,
    });

    await context.close();
  });

  test("marks a commit only this checkout has and pushes the branch", async ({ browser }) => {
    const sent: unknown[] = [];
    const { context, page } = await openCoder(browser, `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`);
    await page.route(new RegExp(`/api/coder/sessions/[^/]+/git$`), async (route) => {
      sent.push(route.request().postDataJSON());
      await route.fulfill({ json: { ok: true, output: "" } });
    });

    // The branch is two ahead, and the commit above the upstream says why.
    await expect(shown(page, '[aria-label="Not pushed"]')).toBeVisible();

    await shown(page, '[aria-label="Push"]').click();

    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toEqual({ action: "push" });

    await context.close();
  });

  test("lists the chat's subagents in their own tab", async ({ browser }) => {
    const { context, page } = await openCoder(
      browser,
      `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`,
      {},
      { viewport: { width: 1400, height: 900 } },
    );

    await shown(page, '[role="tab"]:has-text("Agents")').click();

    // A child says what it is doing, and opens its own chat.
    await expect(shownText(page, "Check the lock order")).toBeVisible();
    await expect(shownText(page, "Run the test suite")).toBeVisible();
    await expect(shownText(page, "needs you")).toBeVisible();
    await expect(shownText(page, "Swift Otter · Scout · 4 messages")).toBeVisible();

    const row = page
      .locator(`a[href="/dashboard/coder/${PROJECT_ID}/e2e-child-a"]:visible`)
      .first();
    await expect(row).toBeVisible();

    await context.close();
  });

  test("switches branch from the branch menu", async ({ browser }) => {
    const sent: unknown[] = [];
    const { context, page } = await openCoder(browser, `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`);
    await page.route(new RegExp(`/api/coder/sessions/[^/]+/branches$`), (route) =>
      route.fulfill({
        json: {
          branches: [
            { name: BRANCH, upstream: "", current: true },
            { name: "main", upstream: "origin/main", current: false },
          ],
        },
      }),
    );
    await page.route(new RegExp(`/api/coder/sessions/[^/]+/git$`), async (route) => {
      sent.push(route.request().postDataJSON());
      await route.fulfill({ json: { ok: true, output: "" } });
    });

    await shown(page, '[aria-label="Branches"]').click();
    await shown(page, '[role="menuitem"]:has-text("main")').click();

    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toEqual({ action: "branch", name: "main" });

    await context.close();
  });

  test("stashes the worktree from the panel menu", async ({ browser }) => {
    const sent: unknown[] = [];
    const { context, page } = await openCoder(browser, `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`);
    await page.route(new RegExp(`/api/coder/sessions/[^/]+/git$`), async (route) => {
      sent.push(route.request().postDataJSON());
      await route.fulfill({ json: { ok: true, output: "" } });
    });

    await shown(page, '[aria-label="More git actions"]').click();
    await shown(page, '[role="menuitem"]:has-text("Stash changes")').click();

    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toEqual({ action: "stash" });

    await context.close();
  });

  test("glides the history down when a refresh brings a change above it", async ({ browser }) => {
    const { context, page } = await openCoder(
      browser,
      `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`,
      { status: { changes: [] } },
    );
    const history = page.getByText("History", { exact: true }).first();
    await expect(history).toBeVisible();
    const beforeTop = (await history.boundingBox())!.y;

    // The next read carries a changed file, so the commit row and the
    // change list appear above History in one commit.
    await page.route(new RegExp(`/api/coder/sessions/[^/]+/status(\\?|$)`), (route) =>
      route.fulfill({
        json: {
          ...STATUS,
          changes: [
            {
              path: "src/new-file.ts",
              originalPath: null,
              added: 1,
              deleted: 0,
              staged: false,
              unstaged: true,
              untracked: false,
              conflicted: false,
            },
          ],
        },
      }),
    );

    // Sample from inside the page, so a slow run cannot miss the glide.
    await page.evaluate(() => {
      const target = [...document.querySelectorAll("span")].find(
        (element) => element.textContent === "History" && element.getBoundingClientRect().width > 0,
      );
      if (!target) throw new Error("no History label on screen");
      const samples: number[] = [];
      (window as unknown as { __historyTops: number[] }).__historyTops = samples;
      const timer = window.setInterval(() => {
        samples.push(target.getBoundingClientRect().top);
        if (samples.length > 60) window.clearInterval(timer);
      }, 16);
    });
    await page.locator('[aria-label="Refresh the worktree"]:visible').first().click();
    await expect
      .poll(async () => history.evaluate((element) => element.getBoundingClientRect().top))
      .toBeGreaterThan(beforeTop + 20);
    const samples = await page.evaluate(
      () => (window as unknown as { __historyTops: number[] }).__historyTops,
    );
    // History passed through places between its old and new ones: it
    // glided down with the insertion instead of snapping.
    expect(samples.some((top) => top > beforeTop && top < samples[samples.length - 1]!)).toBe(true);

    await context.close();
  });

  test("keeps the commit dialog away from a clean tree", async ({ browser }) => {
    const { context, page } = await openCoder(
      browser,
      `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`,
      {
        status: { changes: [] },
      },
    );

    await expect(shownText(page, "Worktree clean. All changes are committed.")).toBeVisible();
    await expect(page.locator('button:has-text("Commit…")')).toHaveCount(0);

    await context.close();
  });

  test("discards a file only after asking", async ({ browser }) => {
    const sent: unknown[] = [];
    const { context, page } = await openCoder(browser, `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`);
    await page.route(new RegExp(`/api/coder/sessions/[^/]+/git$`), async (route) => {
      sent.push(route.request().postDataJSON());
      await route.fulfill({ json: { ok: true, output: "" } });
    });

    await shown(page, '[aria-label="Actions for notes.md"]').click();
    await shown(page, '[role="menuitem"]:has-text("Discard changes")').click();

    await expect(page.locator('[role="alertdialog"]:visible')).toContainText("notes.md");
    await expect(page.locator('[role="alertdialog"]:visible')).toContainText("cannot be undone");
    expect(sent).toHaveLength(0);

    await page.locator('[role="alertdialog"]:visible button:has-text("Discard")').click();

    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toEqual({ action: "discard", paths: ["notes.md"] });

    await context.close();
  });

  test("keeps the file rows tight in the worktree panel", async ({ browser }) => {
    const { context, page } = await openCoder(browser, `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`);
    await shown(page, '[role="tab"][aria-label="Files"]').click();

    const name = page.locator('button:has-text("README.md")').first();
    await expect(name).toBeVisible();
    // The panel is a side column: a row sized like a full page reads as huge.
    const row = name.locator("xpath=..");
    const box = await row.boundingBox();
    expect(box?.height ?? 0).toBeLessThanOrEqual(30);

    await context.close();
  });

  test("opens a file as a tab in the panel", async ({ browser }) => {
    const { context, page } = await openCoder(browser, `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`);
    await shown(page, '[role="tab"][aria-label="Files"]').click();
    await page.locator('button:has-text("README.md")').first().click();

    // The editor gets the width the user dragged the panel to.
    await expect(shown(page, '[role="tab"][aria-label="README.md"]')).toBeVisible();
    await expect(shown(page, '[aria-label="Download README.md"]')).toBeVisible();
    await expect(page.locator('[role="dialog"]:visible')).toHaveCount(0);

    await shown(page, '[aria-label="Close the file tab"]').click();
    await expect(page.locator('[role="tab"][aria-label="README.md"]')).toHaveCount(0);

    await context.close();
  });

  test("edits a file and saves it", async ({ browser }) => {
    const writes: { path: string; content: string }[] = [];
    const { context, page } = await openCoder(browser, `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`);
    await page.route(/\/api\/files\/write/, async (route) => {
      const body = route.request().postDataJSON() as { path: string; content: string };
      writes.push(body);
      await route.fulfill({
        json: { path: body.path, size: body.content.length, modified: Date.now() },
      });
    });

    await shown(page, '[role="tab"][aria-label="Files"]').click();
    await page.locator('button:has-text("README.md")').first().click();

    // Monaco boots its worker after the file arrives, so the editor is late.
    const editor = shown(page, ".monaco-editor");
    await expect(editor).toBeVisible({ timeout: 30_000 });
    await editor.locator(".view-lines").click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type("edited in the panel");

    await expect(shown(page, '[title="Unsaved changes"]')).toBeVisible();
    await shown(page, 'button:has-text("Save")').click();

    await expect.poll(() => writes.length).toBe(1);
    expect(writes[0]?.path).toBe(`/workspaces/user-e2e/${WORKTREE}/README.md`);
    expect(writes[0]?.content).toContain("edited in the panel");
    await expect(shown(page, 'button:has-text("Save")')).toBeDisabled();

    await context.close();
  });

  test("asks about a selection in the editor", async ({ browser }) => {
    const { context, page } = await openCoder(browser, `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`);
    await shown(page, '[role="tab"][aria-label="Files"]').click();
    await page.locator('button:has-text("README.md")').first().click();

    const editor = shown(page, ".monaco-editor");
    await expect(editor).toBeVisible({ timeout: 30_000 });
    await editor.locator(".view-lines").click();
    await page.keyboard.press("ControlOrMeta+A");

    const chip = page.locator('[data-slot="selection-ask-chip"]:visible');
    await expect(chip).toBeVisible();
    await expect(chip).toHaveCSS("opacity", "1");
    await chip.getByRole("button", { name: "Ask about this selection" }).click();

    const composer = page.locator('textarea[placeholder="Message Saale..."]:visible').first();
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue(new RegExp(`In \`[^\`]*README\\.md:1\`:\\n> # e2e readme`));
    await context.close();
  });

  test("asks about a selection in a commit diff", async ({ browser }) => {
    const { context, page } = await openCoder(browser, `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`);
    await page.route(/\/commit-diff\?/, (route) => {
      const url = new URL(route.request().url());
      return route.fulfill({
        json: url.searchParams.get("path")
          ? {
              path: "src/a.ts",
              binary: false,
              original: "old\n",
              modified: "new\n",
              preview: null,
            }
          : {
              files: [{ path: "src/a.ts", originalPath: null, status: "M", added: 1, deleted: 1 }],
            },
      });
    });
    await page.getByText("add the coder panel with a subject").first().click();
    await page.getByText("a.ts", { exact: true }).first().click();

    // The modified side is the last editor in the inline diff. Its real
    // view-lines come after the inline zone that shows the original side.
    const modifiedEditor = page.locator(".monaco-editor").last();
    await expect(modifiedEditor).toBeVisible({ timeout: 30_000 });
    // The inline zone for the original side renders after the diff computes,
    // and the editor moves until it does. Wait for both view-lines to settle.
    await expect.poll(() => modifiedEditor.locator(".view-lines").count()).toBe(2);
    await modifiedEditor.locator(".view-lines").last().click();
    await page.keyboard.press("ControlOrMeta+A");

    const chip = page.locator('[data-slot="selection-ask-chip"]:visible');
    await expect(chip).toBeVisible();
    await expect(chip).toHaveCSS("opacity", "1");
    await chip.getByRole("button", { name: "Ask about this selection" }).click();

    const composer = page.locator('textarea[placeholder="Message Saale..."]:visible').first();
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue(new RegExp(`In \`src/a\\.ts:1 \\(modified\\)\`:\\n> new`));
    await context.close();
  });

  test("asks about a selection in the markdown preview", async ({ browser }) => {
    const { context, page } = await openCoder(browser, `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`);
    await shown(page, '[role="tab"][aria-label="Files"]').click();
    await page.locator('button:has-text("README.md")').first().click();
    await page.locator('[data-slot="tabs-trigger"]:visible', { hasText: "Preview" }).click();

    await expect(page.locator(".markdown-body:visible").first()).toBeVisible();
    await page.evaluate(() => {
      const body = [...document.querySelectorAll<HTMLElement>(".markdown-body")].find(
        (el) => el.getBoundingClientRect().width > 0,
      );
      const target = body?.querySelector("h1") ?? body;
      if (!target) throw new Error("no markdown preview to select");
      const range = document.createRange();
      range.selectNodeContents(target);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    });

    const chip = page.locator('[data-slot="selection-ask-chip"]:visible');
    await expect(chip).toBeVisible();
    await expect(chip).toHaveCSS("opacity", "1");
    await chip.getByRole("button", { name: "Ask about this selection" }).click();

    const composer = page.locator('textarea[placeholder="Message Saale..."]:visible').first();
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue(new RegExp(`In \`[^\`]*README\\.md\`:\\n> e2e readme`));
    await context.close();
  });

  test("keeps the panel tabs on one row when a file is open", async ({ browser }) => {
    const { context, page } = await openCoder(browser, `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`);
    await shown(page, '[role="tab"][aria-label="Files"]').click();
    await page.locator('button:has-text("README.md")').first().click();
    await expect(shown(page, '[role="tab"][aria-label="README.md"]')).toBeVisible();

    // A wrapped row is clipped by the strip, so the tabs it holds go unseen.
    const first = (await shown(page, '[role="tab"][aria-label="Project"]').boundingBox())!;
    const last = (await shown(page, '[role="tab"][aria-label="Ports"]').boundingBox())!;
    expect(Math.abs(first.y - last.y)).toBeLessThanOrEqual(1);

    await context.close();
  });

  test("fits every panel tab in a narrow strip", async ({ browser }) => {
    const { context, page } = await openCoder(browser, `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`);
    await shown(page, '[role="tab"][aria-label="Files"]').click();
    await page.locator('button:has-text("README.md")').first().click();
    await expect(shown(page, '[role="tab"][aria-label="README.md"]')).toBeVisible();

    // Seven tabs in a 320px panel: the strip keeps the icons and names each one
    // in its tooltip, and no tab hangs past its edge.
    const strip = (await shown(page, '[data-slot="tab-strip"]').boundingBox())!;
    expect(await page.locator('button[aria-label^="Scroll the tabs"]:visible').count()).toBe(0);
    for (const name of ["Project", "Tools", "Files", "README.md", "Terminal", "Agents", "Ports"]) {
      const tab = page.locator(`[role="tab"][aria-label="${name}"]:visible`).first();
      const box = (await tab.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(strip.x);
      expect(box.x + box.width).toBeLessThanOrEqual(strip.x + strip.width);
      await expect(tab).toHaveAttribute("title", name);
    }

    await context.close();
  });

  test("scrolls its tabs to the one a narrow panel has no room for", async ({ browser }) => {
    const { context, page } = await openCoder(browser, `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`);
    // A commit's file opens the Diff tab and a file from the tree opens the file
    // tab: eight tabs, one past the strip's edge.
    await page.route(/\/commit-diff\?/, (route) => {
      const url = new URL(route.request().url());
      return route.fulfill({
        json: url.searchParams.get("path")
          ? {
              path: "src/a.ts",
              binary: false,
              original: "old\n",
              modified: "new\n",
              preview: null,
            }
          : {
              files: [{ path: "src/a.ts", originalPath: null, status: "M", added: 1, deleted: 1 }],
            },
      });
    });
    await page.getByText("add the coder panel with a subject").first().click();
    await page.getByText("a.ts", { exact: true }).first().click();
    await expect(shown(page, '[role="tab"][aria-label="Diff"]')).toBeVisible();
    await shown(page, '[role="tab"][aria-label="Files"]').click();
    await page.locator('button:has-text("README.md")').first().click();

    const scroller = page.locator('[data-slot="tab-strip"] .no-scrollbar:visible').first();
    const stripEdge = async () => {
      const box = (await scroller.boundingBox())!;
      return { left: box.x, right: box.x + box.width };
    };
    const ports = page.locator('[role="tab"][aria-label="Ports"]:visible').first();
    const portsBox = (await ports.boundingBox())!;
    expect(portsBox.x + portsBox.width).toBeGreaterThan((await stripEdge()).right);

    // The chevron beside the strip scrolls it, and the wheel over the row does too.
    const right = page.getByRole("button", { name: "Scroll the tabs right" });
    await right.click();
    await expect.poll(() => scroller.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
    await expect(page.getByRole("button", { name: "Scroll the tabs left" })).toBeVisible();
    const box = (await scroller.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -400);
    await expect.poll(() => scroller.evaluate((el) => el.scrollLeft)).toBe(0);

    // The rail opens the panel on its tab, and the strip brings that tab into view.
    await page.getByRole("button", { name: "Hide the worktree panel" }).click();
    await page
      .locator('[data-slot="session-panel-rail"]:visible')
      .getByRole("button", { name: "Ports" })
      .click();
    await expect
      .poll(async () => {
        const tab = (await ports.boundingBox())!;
        const edge = await stripEdge();
        return tab.x >= edge.left && tab.x + tab.width <= edge.right;
      })
      .toBe(true);

    await context.close();
  });

  test("keeps the chat list wide while it loads", async ({ browser }) => {
    const { context, page } = await openCoder(
      browser,
      `/dashboard/coder/${PROJECT_ID}`,
      {},
      { viewport: { width: 1280, height: 900 } },
    );
    // Hold the list's answer, so its loading state is what is on screen.
    await page.route(/\/api\/chat\/sessions\?projectId=[^&]+$/, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 2_500));
      return route.fallback();
    });

    const row = page.locator('[data-slot="session-row"]').first();
    await expect(row).toBeVisible();
    await row.locator("a").first().click();

    const column = page.locator('main div[style*="width"]').first();
    const card = column.locator(".glass-panel").first();
    // The skeleton alone must not size the panel: it fills the column at every
    // point of its load.
    await expect(card.getByRole("status", { name: "Loading your chats" })).toBeVisible();
    const sizes = await column.evaluate((element) => ({
      column: Math.round(element.getBoundingClientRect().width),
      card: Math.round(
        (element.querySelector(".glass-panel") ?? element).getBoundingClientRect().width,
      ),
    }));
    expect(sizes.card).toBe(sizes.column);

    await context.close();
  });

  test("keeps the chat list its usual width beside a chat on a small laptop", async ({
    browser,
  }) => {
    // 900px: a chat list beside the chat, and a worktree panel that is a sheet
    // rather than a column. The list must not shrink to pay for a column the
    // window cannot show.
    const { context, page } = await openCoder(
      browser,
      `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`,
      {},
      { viewport: { width: 900, height: 900 } },
    );

    const row = shown(page, '[data-slot="session-row"]');
    await expect(row).toBeVisible();
    const column = await row.evaluate((element) => {
      const sidebar = element.closest("div[style]");
      return sidebar ? Math.round(sidebar.getBoundingClientRect().width) : 0;
    });
    expect(column).toBeGreaterThanOrEqual(240);

    await context.close();
  });

  test("runs a command in the worktree from the terminal tab", async ({ browser }) => {
    const { context, page } = await openCoder(browser, `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`);
    await shown(page, '[role="tab"][aria-label="Terminal"]').click();
    await expect(page.getByText(BRANCH, { exact: false }).first()).toBeVisible();
    await expect(shown(page, '[aria-label="Terminal output"] .xterm')).toBeVisible();

    const sent = page.waitForRequest(
      (request) => request.url().endsWith("/terminal") && request.method() === "POST",
    );
    const input = shown(page, '[aria-label="Terminal command"]');
    await input.fill("npm test");
    await input.press("Enter");

    expect((await sent).postDataJSON()).toMatchObject({ command: "npm test" });

    // The terminal draws the run into the DOM, so the output is readable here.
    await expect(page.getByText(/2 passed/)).toBeVisible();
    await expect(page.getByText(/exit 0/)).toBeVisible();

    await context.close();
  });

  test("lists the ports a dev server took, each with a link that opens it", async ({ browser }) => {
    const { context, page } = await openCoder(browser, `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`);
    await shown(page, '[role="tab"][aria-label="Ports"]').click();

    await expect(shownText(page, "5173")).toBeVisible();
    // A loopback bind is listed with a hint rather than a link.
    await expect(shownText(page, "8080")).toBeVisible();
    await expect(shownText(page, "loopback")).toBeVisible();
    await expect(page.locator('[aria-label="Open port 8080 in a new tab"]')).toHaveCount(0);

    const open = page.locator('[aria-label="Open port 5173 in a new tab"]');
    await expect(open).toHaveAttribute("href", PREVIEW_URL);
    await expect(open).toHaveAttribute("target", "_blank");
    await expect(open).toHaveAttribute("rel", "noreferrer");

    await context.close();
  });

  test("flips a tool switch from the panel's tools tab", async ({ browser }) => {
    const { context, page } = await openCoder(browser, `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`);
    await shown(page, '[role="tab"][aria-label="Tools"]').click();

    const web = shown(page, '[role="switch"][aria-label="Web"]');
    await expect(web).toHaveAttribute("aria-checked", "true");

    const saved = page.waitForRequest(
      (request) =>
        request.url().endsWith(`/api/chat/sessions/${CHAT_ID}`) && request.method() === "PATCH",
    );
    await web.click();
    expect((await saved).postDataJSON()).toMatchObject({ toolConfig: { web: false } });
    await expect(web).toHaveAttribute("aria-checked", "false");

    await context.close();
  });

  test("stops a dev server from the port row menu", async ({ browser }) => {
    const { context, page } = await openCoder(browser, `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`);
    await shown(page, '[role="tab"][aria-label="Ports"]').click();
    await shown(page, '[aria-label="Port 5173 actions"]').click();

    const kill = page.waitForRequest((request) => request.url().endsWith("/ports/5173/kill"));
    await page.getByRole("menuitem", { name: "Stop server" }).click();
    await expect((await kill).method()).toBe("POST");

    await context.close();
  });

  test("keeps the chat when git refuses to remove its worktree", async ({ browser }) => {
    const context = await sessionContext(browser);
    const page = await context.newPage();
    await mockCoder(page);
    // git refuses to remove a worktree that still holds uncommitted work.
    await page.route(/\/api\/chat\/sessions\/delete$/, (route) =>
      route.fulfill({
        json: {
          queued: [],
          failed: [{ sessionId: CHAT_ID, error: "error: the working tree is dirty" }],
        },
      }),
    );

    await gotoAndSettle(page, `/dashboard/coder/${PROJECT_ID}`);
    await page
      .getByRole("button", { name: /Actions for A coder chat/ })
      .first()
      .click();
    await page.getByRole("menuitem", { name: "Delete chat" }).click();
    await page.getByRole("button", { name: "Delete", exact: true }).click();

    await expect(page.getByText(/working tree is dirty/)).toBeVisible();
    // The row is still there: nothing was half-deleted.
    await expect(
      page.getByText("A coder chat with a long title", { exact: false }).first(),
    ).toBeVisible();

    await context.close();
  });

  test("fits the project list and the chat page at phone widths", async ({ browser }) => {
    for (const viewport of VIEWPORTS) {
      const context = await sessionContext(browser, {
        viewport: { width: viewport.width, height: viewport.height },
      });
      const page = await context.newPage();
      await mockCoder(page);

      for (const route of ["/dashboard/coder", `/dashboard/coder/${PROJECT_ID}`]) {
        await gotoAndSettle(page, route);
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow, `${route} at ${viewport.name}`).toBeLessThanOrEqual(1);
      }

      // Four tabs and a preview URL have to fit the same panel, which is a
      // sheet at this width.
      await gotoAndSettle(page, `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`);
      await shown(page, '[aria-label="Open worktree panel"]').click();
      await shown(page, '[role="tab"][aria-label="Ports"]').click();
      await expect(shownText(page, "5173")).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `ports at ${viewport.name}`).toBeLessThanOrEqual(1);

      await context.close();
    }
  });
});
