/**
 * A documents project, end to end.
 *
 * The kind decides what the pages are: the folder and the document in front of
 * the user, and — inside a chat — a files panel where a code chat gets its
 * worktree.
 */

import { expect, test, type Browser, type Page } from "@playwright/test";

import { gotoAndSettle, sessionContext } from "./utils";

const PROJECT_ID = "e2e-docs-project";
const CHAT_ID = "e2e-docs-chat";
const NEW_CHAT_ID = "e2e-docs-new-chat";
const REPO = "projects/e2e-docs";
const ROOT = `/w/e2e-docs`;
const DOC = `${ROOT}/q3-review.md`;
const NOW = new Date().toISOString();

const PROJECT = {
  id: PROJECT_ID,
  name: "2026 quarterly reviews",
  slug: "e2e-docs",
  repoPath: REPO,
  defaultBranch: "main",
  originUrl: null,
  envFiles: [],
  setupScript: null,
  kind: "docs",
  chatMode: "repo",
};

const CHAT = { id: CHAT_ID, title: "Q3 numbers check", lastActivityAt: NOW };

const MARKDOWN = ["# Q3 2026 review", "", "Headcount closed Q3 at **418**, up 24 on Q2."].join(
  "\n",
);

/** The stubbed endpoints a documents project reads. */
async function mockDocs(page: Page) {
  await page.route(new RegExp(`/api/coder/projects/${PROJECT_ID}$`), (route) =>
    route.fulfill({ json: { project: PROJECT, chats: [CHAT] } }),
  );

  await page.route(new RegExp(`/api/coder/projects/${PROJECT_ID}/status$`), (route) =>
    route.fulfill({
      json: {
        checkout: null,
        commits: [],
        pullRequests: [],
        ports: [],
        setup: { script: null, ranAt: null },
      },
    }),
  );

  await page.route(/\/api\/chat\/sessions(\?projectId=[^&]*)?$/, (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    return route.fulfill({
      json: {
        project: { id: PROJECT_ID, name: PROJECT.name, slug: PROJECT.slug, defaultBranch: "main" },
        sessions: [
          {
            id: CHAT_ID,
            title: CHAT.title,
            temporary: false,
            pinned: false,
            messageCount: 1,
            watcherCount: 0,
            isGenerating: false,
            origin: "user",
            createdAt: NOW,
            updatedAt: NOW,
            lastActivityAt: NOW,
          },
        ],
      },
    });
  });

  // The chat's own state says what kind of project it belongs to.
  await page.route(new RegExp(`/api/coder/sessions/[^/]+/status(\\?|$)`), (route) =>
    route.fulfill({
      json: {
        deleting: false,
        worktree: { path: REPO, branch: "main", baseSha: "", mode: "repo" },
        project: {
          id: PROJECT_ID,
          name: PROJECT.name,
          slug: PROJECT.slug,
          kind: "docs",
          repoPath: REPO,
        },
        branch: "main",
        head: "",
        upstream: "",
        ahead: 0,
        behind: 0,
        changes: [],
        commits: [],
        commitsTruncated: false,
        remotes: [],
        stashes: 0,
        scripts: [],
        provisioning: null,
        setupFailure: null,
      },
    }),
  );

  await page.route(/\/api\/coder\/sessions\/[^/]+\/ports$/, (route) =>
    route.fulfill({ json: { enabled: false, domain: null, ports: [] } }),
  );

  await page.route(/\/api\/chat\/sessions\/[^/]+\/messages/, (route) =>
    route.fulfill({ json: { messages: [], session: { title: CHAT.title } } }),
  );

  await page.route(/\/api\/files\/list\?/, (route) =>
    route.fulfill({
      json: {
        target: {
          id: "user",
          label: "files",
          root: ROOT,
          capabilities: {
            upload: true,
            createFile: true,
            createDirectory: true,
            rename: true,
            remove: true,
          },
        },
        path: ROOT,
        entries: [
          {
            name: "q3-review.md",
            path: DOC,
            kind: "file",
            size: 850,
            modified: Date.now(),
            writable: true,
          },
          {
            name: "q2-review.md",
            path: `${ROOT}/q2-review.md`,
            kind: "file",
            size: 620,
            modified: Date.now(),
            writable: true,
          },
        ],
        truncated: false,
      },
    }),
  );

  await page.route(/\/api\/files\/raw\?/, (route) =>
    route.fulfill({ status: 200, contentType: "text/markdown", body: MARKDOWN }),
  );

  await page.route(/\/api\/chat\/sessions$/, (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    return route.fulfill({ json: { session: { id: NEW_CHAT_ID } } });
  });

  await page.route(/\/api\/settings$/, (route) =>
    route.fulfill({ json: { settings: { model: null, thinkingLevel: "off" } } }),
  );
}

async function open(browser: Browser, path: string) {
  const context = await sessionContext(browser);
  const page = await context.newPage();
  await mockDocs(page);
  await gotoAndSettle(page, path);
  return { context, page };
}

test.describe("documents project", () => {
  test("opens on its folder, with an action for each thing in it", async ({ browser }) => {
    const { context, page } = await open(browser, `/dashboard/coder/${PROJECT_ID}`);

    // The rail: the project, its documents, and its chats.
    await expect(page.getByText(PROJECT.name).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "q3-review.md" })).toBeVisible();
    await expect(page.getByRole("button", { name: "New document" })).toBeVisible();
    await expect(page.getByRole("button", { name: "New chat" })).toBeVisible();

    // Nothing is open, so the pane asks for one instead of showing an empty box.
    await expect(page.getByText("No document open")).toBeVisible();

    await context.close();
  });

  test("opens a document in the pane, rendered", async ({ browser }) => {
    const { context, page } = await open(browser, `/dashboard/coder/${PROJECT_ID}`);
    await page.getByRole("button", { name: "q3-review.md" }).click();

    // The document is what the pane shows, and it is already rendered.
    await expect(page).toHaveURL(/[?&]doc=/);
    await expect(page.getByRole("heading", { name: "Q3 2026 review" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Preview" })).toBeVisible();

    await context.close();
  });

  test("gives a documents chat files, not a worktree", async ({ browser }) => {
    const { context, page } = await open(browser, `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`);

    // The chat is the usual one; the panel beside it browses the folder.
    const panel = page.locator("[data-slot=session-panel]:visible").first();
    await expect(panel.getByRole("tab", { name: "Files" })).toBeVisible();
    for (const tab of ["Project", "Terminal", "Ports"]) {
      await expect(panel.getByRole("tab", { name: tab })).toHaveCount(0);
    }
    await expect(panel.getByText("Reading the worktree")).toHaveCount(0);

    // A file opens as its own tab, the same way the worktree panel's does.
    await panel
      .getByRole("button", { name: /q3-review\.md/ })
      .first()
      .click();
    await expect(panel.getByRole("tab", { name: "q3-review.md" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Q3 2026 review" })).toBeVisible();

    await context.close();
  });

  test("carries the open document into a chat it starts", async ({ browser }) => {
    const { context, page } = await open(browser, `/dashboard/coder/${PROJECT_ID}`);
    await page.getByRole("button", { name: "q3-review.md" }).click();
    await expect(page.getByRole("heading", { name: "Q3 2026 review" })).toBeVisible();

    // The chat starts from the panel's folder, and the document comes with it.
    await page.getByRole("button", { name: "New chat" }).click();
    await expect(page).toHaveURL(
      new RegExp(`/dashboard/coder/${PROJECT_ID}/${NEW_CHAT_ID}\\?doc=`),
    );

    const panel = page.locator("[data-slot=session-panel]:visible").first();
    await expect(panel.getByRole("tab", { name: "q3-review.md" })).toBeVisible();
    await expect(panel.getByRole("heading", { name: "Q3 2026 review" })).toBeVisible();

    await context.close();
  });
});
