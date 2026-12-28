/**
 * A documents project, end to end.
 *
 * The kind decides what the pages are: the folder and the document in front of
 * the user, and — inside a chat — a files panel where a code chat gets its
 * worktree.
 */

import { expect, test, type Browser, type Page } from "@playwright/test";

import { gotoAndSettle, sessionContext } from "./utils";
import {
  DOCS_CHAT_ID,
  DOCS_MARKDOWN,
  DOCS_PROJECT,
  DOCS_PROJECT_ID,
  DOCS_WORKSPACE,
  mockDocsProject,
} from "./coder-docs-mocks";

const PROJECT_ID = DOCS_PROJECT_ID;
const CHAT_ID = DOCS_CHAT_ID;
const NEW_CHAT_ID = "e2e-docs-new-chat";
const DOCS_ROOT = `${DOCS_WORKSPACE}/${DOCS_PROJECT.repoPath}`;
const EXISTING_CHAT = {
  id: CHAT_ID,
  title: "Q3 numbers check",
  lastActivityAt: new Date().toISOString(),
};
async function open(
  browser: Browser,
  path: string,
  prepare?: (page: Page) => Promise<void> | void,
) {
  const context = await sessionContext(browser);
  const page = await context.newPage();
  await mockDocsProject(page);
  await prepare?.(page);
  await gotoAndSettle(page, path);
  return { context, page };
}

/** The document as the chat left it. */
const REWRITTEN = [
  "# Q3 2026 review, revised",
  "",
  "Headcount closed Q3 at 429, up 35 on Q2.",
].join("\n");

test.describe("documents project", () => {
  test("opens on its folder, with an action for each thing in it", async ({ browser }) => {
    const { context, page } = await open(browser, `/dashboard/coder/${PROJECT_ID}`);

    // The rail: the project, its documents, and its chats.
    await expect(page.getByText(DOCS_PROJECT.name).first()).toBeVisible();
    await expect(page.getByRole("button", { name: /^q3-review\.md/ })).toBeVisible();
    await expect(page.getByRole("button", { name: "New document" })).toBeVisible();
    await expect(page.getByRole("button", { name: "New chat" })).toBeVisible();

    // Nothing is open, so the pane asks for one instead of showing an empty box.
    await expect(page.getByText("No document open")).toBeVisible();

    await context.close();
  });

  test("offers a new document when the folder is empty", async ({ browser }) => {
    const { context, page } = await open(
      browser,
      `/dashboard/coder/${PROJECT_ID}`,
      async (page) => {
        // Added after the project's own routes, so it is the one that answers.
        await page.route(/\/api\/files\/list\?/, (route) =>
          route.fulfill({
            json: {
              target: {
                id: "user",
                label: "files",
                root: "/w/e2e-user",
                capabilities: { upload: true, createFile: true, createDirectory: true },
              },
              path: DOCS_PROJECT.repoPath,
              entries: [],
              truncated: false,
            },
          }),
        );
      },
    );

    // Nothing in the folder means no group to carry the action, so the empty
    // state has one of its own.
    await expect(page.getByText("This folder is empty.")).toBeVisible();
    await page.getByRole("button", { name: "New document" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(page.getByRole("heading", { name: "New document" })).toBeVisible();

    await context.close();
  });

  test("uploads a file dropped on the page into the open folder", async ({ browser }) => {
    const inits: string[] = [];
    const { context, page } = await open(
      browser,
      `/dashboard/coder/${PROJECT_ID}`,
      async (page) => {
        await page.route(/\/api\/files\/upload\/init\?/, async (route) => {
          inits.push(route.request().postData() ?? "");
          await route.fulfill({ json: { uploadId: "e2e-upload" } });
        });
        await page.route(/\/api\/files\/upload\/chunk\?/, (route) => route.fulfill({ json: {} }));
        await page.route(/\/api\/files\/upload\/complete\?/, (route) =>
          route.fulfill({ json: {} }),
        );
      },
    );

    const zone = page.locator('[data-slot="docs-drop-zone"]').first();
    const dataTransfer = await page.evaluateHandle(() => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(["dropped"], "q4-review.md", { type: "text/markdown" }));
      return transfer;
    });
    await zone.dispatchEvent("dragenter", { dataTransfer });
    await zone.dispatchEvent("dragover", { dataTransfer });
    await expect(page.getByText("Drop files to upload")).toBeVisible();

    await zone.dispatchEvent("drop", { dataTransfer });

    await expect(page.getByText("Uploaded 1 file")).toBeVisible();
    // The drop lands wherever the user is standing in the tree.
    expect(inits).toHaveLength(1);
    expect(JSON.parse(inits[0]!)).toMatchObject({
      path: DOCS_PROJECT.repoPath,
      name: "q4-review.md",
    });

    await context.close();
  });

  test("opens a document in the pane, rendered", async ({ browser }) => {
    const { context, page } = await open(browser, `/dashboard/coder/${PROJECT_ID}`);
    await page.getByRole("button", { name: /^q3-review\.md/ }).click();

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
    await page.getByRole("button", { name: /^q3-review\.md/ }).click();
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

  test("opens a document full width on a phone, with the way back", async ({ browser }) => {
    const context = await sessionContext(browser, { viewport: { width: 375, height: 812 } });
    const page = await context.newPage();
    await mockDocsProject(page);
    await gotoAndSettle(page, `/dashboard/coder/${PROJECT_ID}`);

    // The folder is the page until a document is open.
    await expect(page.getByRole("button", { name: /^q3-review\.md/ })).toBeVisible();
    await expect(page.getByText("No document open")).toBeHidden();

    await page.getByRole("button", { name: /^q3-review\.md/ }).click();
    await expect(page.getByRole("heading", { name: "Q3 2026 review" })).toBeVisible();
    await expect(page.getByRole("button", { name: "New document" })).toBeHidden();

    // The way back is the only thing the reader adds at this width.
    await page.getByRole("button", { name: "Back to the files" }).click();
    await expect(page.getByRole("button", { name: "New document" })).toBeVisible();

    await context.close();
  });

  test("keeps a documents chat's files behind its header button on a phone", async ({
    browser,
  }) => {
    const context = await sessionContext(browser, { viewport: { width: 375, height: 812 } });
    const page = await context.newPage();
    await mockDocsProject(page);
    await gotoAndSettle(page, `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`);

    // No rail at this width, so the panel opens over the chat.
    await expect(page.locator("[data-slot=session-panel]:visible")).toHaveCount(0);
    await page.getByRole("button", { name: "Open documents panel" }).click();
    await expect(page.getByRole("tab", { name: "Files" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Terminal" })).toHaveCount(0);

    await context.close();
  });

  test("reads the document again when a chat rewrites it", async ({ browser }) => {
    const { context, page } = await open(browser, `/dashboard/coder/${PROJECT_ID}`);
    await page.getByRole("button", { name: /^q3-review\.md/ }).click();
    await expect(page.getByRole("heading", { name: "Q3 2026 review" })).toBeVisible();

    // What the agent wrote lands on disk, and the turn that wrote it ends.
    await page.route(/\/api\/files\/raw\?/, (route) =>
      route.fulfill({ status: 200, contentType: "text/markdown", body: REWRITTEN }),
    );
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("files-changed")));

    await expect(page.getByRole("heading", { name: "Q3 2026 review, revised" })).toBeVisible();

    await context.close();
  });

  test("keeps text the user typed when the file changes underneath", async ({ browser }) => {
    const { context, page } = await open(browser, `/dashboard/coder/${PROJECT_ID}`);
    await page.getByRole("button", { name: /^q3-review\.md/ }).click();
    await page.getByRole("tab", { name: "Code" }).click();

    const editor = page.locator(".monaco-editor");
    await expect(editor).toBeVisible({ timeout: 30_000 });
    await editor.locator(".view-lines").click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type(" typed by the user");

    await page.route(/\/api\/files\/raw\?/, (route) =>
      route.fulfill({ status: 200, contentType: "text/markdown", body: REWRITTEN }),
    );
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("files-changed")));

    // The buffer is the user's until they save it.
    await expect(editor).toContainText("typed by the user");
    await expect(page.getByText("Unsaved")).toBeVisible();

    await context.close();
  });

  test("reads a chat's open document again when its turn ends", async ({ browser }) => {
    let reads = 0;
    const { context, page } = await open(
      browser,
      `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}?doc=projects/e2e-docs/q3-review.md`,
      async (target) => {
        // The first read is the document as it was; the turn end finds it
        // rewritten.
        await target.route(/\/api\/files\/raw\?/, (route) => {
          reads += 1;
          return route.fulfill({
            status: 200,
            contentType: "text/markdown",
            body: reads === 1 ? DOCS_MARKDOWN : REWRITTEN,
          });
        });
        await target.route(/\/api\/chat\/sessions\/[^/]+\/stream/, (route) =>
          route.fulfill({
            status: 200,
            contentType: "text/event-stream",
            body:
              `event: tool_end\ndata: ${JSON.stringify({
                turnId: "e2e-turn",
                toolCallId: "e2e-call",
                toolName: "write",
                result: "ok",
              })}\n\n` + `event: turn_end\ndata: {"turnId":"e2e-turn"}\n\n`,
          }),
        );
      },
    );

    const panel = page.locator("[data-slot=session-panel]:visible").first();
    await expect(panel.getByRole("tab", { name: "q3-review.md" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Q3 2026 review, revised" })).toBeVisible({
      timeout: 20_000,
    });

    await context.close();
  });

  test("opens a relative link inside a document in place", async ({ browser }) => {
    const { context, page } = await open(
      browser,
      `/dashboard/coder/${PROJECT_ID}`,
      async (page) => {
        // A document whose text points at the other file in the folder.
        await page.route(/\/api\/files\/raw\?/, (route) => {
          const path = new URL(route.request().url()).searchParams.get("path") ?? "";
          const body = path.endsWith("q3-review.md")
            ? "# Q3 2026 review\n\nSee [the Q2 review](q2-review.md)."
            : "# Q2 2026 review\n\nHeadcount closed Q2 at 405.";
          return route.fulfill({ status: 200, contentType: "text/markdown", body });
        });
      },
    );

    await page.getByRole("button", { name: /^q3-review\.md/ }).click();
    await expect(page.getByRole("heading", { name: "Q3 2026 review" })).toBeVisible();
    await page.getByRole("link", { name: "the Q2 review" }).click();

    // The linked document opens in place, not in a new tab.
    await expect(page).toHaveURL(/[?&]doc=.*q2-review\.md/);
    await expect(page.getByRole("heading", { name: "Q2 2026 review" })).toBeVisible();

    await context.close();
  });

  test("opens a relative link inside a document beside a chat", async ({ browser }) => {
    const { context, page } = await open(
      browser,
      `/dashboard/coder/${PROJECT_ID}`,
      async (page) => {
        // A document whose text points at the other file in the folder.
        await page.route(/\/api\/files\/raw\?/, (route) => {
          const path = new URL(route.request().url()).searchParams.get("path") ?? "";
          const body = path.endsWith("q3-review.md")
            ? "# Q3 2026 review\n\nSee [the Q2 review](q2-review.md)."
            : "# Q2 2026 review\n\nHeadcount closed Q2 at 405.";
          return route.fulfill({ status: 200, contentType: "text/markdown", body });
        });
      },
    );

    // The document is the one the chat is started from.
    await page.getByRole("button", { name: /^q3-review\.md/ }).click();
    await expect(page.getByRole("heading", { name: "Q3 2026 review" })).toBeVisible();
    await page.getByRole("button", { name: "New chat" }).click();

    const panel = page.locator("[data-slot=session-panel]:visible").first();
    await expect(panel.getByRole("tab", { name: "q3-review.md" })).toBeVisible();
    await expect(panel.getByRole("heading", { name: "Q3 2026 review" })).toBeVisible();

    // Clicking the link opens the linked document in the panel, in place.
    await panel.getByRole("link", { name: "the Q2 review" }).click();

    await expect(panel.getByRole("tab", { name: "q2-review.md" })).toBeVisible();
    await expect(panel.getByRole("heading", { name: "Q2 2026 review" })).toBeVisible();

    await context.close();
  });

  test("keeps the rail mounted when a chat opens", async ({ browser }) => {
    const projectReads: string[] = [];
    const { context, page } = await open(
      browser,
      `/dashboard/coder/${PROJECT_ID}`,
      async (target) => {
        await target.route(new RegExp(`/api/coder/projects/${PROJECT_ID}$`), (route) => {
          projectReads.push(route.request().url());
          return route.fallback();
        });
      },
    );

    const rail = page.locator('[data-slot="docs-drop-zone"]').first();
    await expect(rail.getByRole("button", { name: /^q3-review\.md/ })).toBeVisible();
    // A mark on the element itself: a remount replaces the node and drops it.
    await rail.evaluate((element) => element.setAttribute("data-probe", "same"));
    const before = projectReads.length;

    await page.getByRole("link", { name: /Q3 numbers check/ }).click();
    await expect(page).toHaveURL(new RegExp(`/dashboard/coder/${PROJECT_ID}/${CHAT_ID}$`), {
      timeout: 30_000,
    });

    // The rail is the one that was already there: opening a chat beside it
    // reads neither the project nor its folder again.
    await expect(rail).toHaveAttribute("data-probe", "same");
    await expect(rail.getByRole("button", { name: /^q3-review\.md/ })).toBeVisible();
    expect(projectReads).toHaveLength(before);
    await context.close();
  });

  test("keeps the project's files beside a chat", async ({ browser }) => {
    const { context, page } = await open(browser, `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`);

    // A documents chat keeps the same rail, so a document is one click away
    // while the chat runs.
    await page
      .getByRole("button", { name: /^q3-review\.md/ })
      .first()
      .click();

    // A soft navigation under a shared server: every worker's page asks the same
    // one for the next route, so the URL lands well after the click.
    await expect(page).toHaveURL(new RegExp(`/dashboard/coder/${PROJECT_ID}/${CHAT_ID}\\?doc=`), {
      timeout: 30_000,
    });
    // The document opens in the panel beside the chat.
    const panel = page.locator("[data-slot=session-panel]:visible").first();
    await expect(panel.getByRole("tab", { name: "q3-review.md" })).toBeVisible();

    await context.close();
  });
  test("shows a document it created without a reload", async ({ browser }) => {
    // The rail is the only list on this page, so a row that appears is the
    // broadcast reaching it.
    let exists = false;
    const created = "e2e-new-doc.md";
    const { context, page } = await open(
      browser,
      `/dashboard/coder/${PROJECT_ID}`,
      async (target) => {
        await target.route(/\/api\/files\/create\?/, (route) => {
          exists = true;
          return route.fulfill({ json: { ok: true } });
        });
        await target.route(/\/api\/files\/list\?/, (route) =>
          route.fulfill({
            json: {
              target: { id: "user", label: "files", root: DOCS_WORKSPACE },
              path: DOCS_ROOT,
              entries: [
                {
                  name: "q3-review.md",
                  path: `${DOCS_ROOT}/q3-review.md`,
                  kind: "file",
                  size: 850,
                  modified: Date.now(),
                  writable: true,
                },
                ...(exists
                  ? [
                      {
                        name: created,
                        path: `${DOCS_ROOT}/${created}`,
                        kind: "file",
                        size: 0,
                        modified: Date.now(),
                        writable: true,
                      },
                    ]
                  : []),
              ],
              truncated: false,
            },
          }),
        );
      },
    );

    const rail = page.locator('[data-slot="docs-drop-zone"]').first();
    await expect(rail.getByRole("button", { name: /^q3-review\.md/ })).toBeVisible();
    await expect(rail.getByRole("button", { name: new RegExp(`^${created}`) })).toHaveCount(0);

    await rail.getByRole("button", { name: "New document" }).click();
    await page.getByLabel("Name").fill(created);
    await page.getByRole("button", { name: "Create" }).click();

    await expect(rail.getByRole("button", { name: new RegExp(`^${created}`) })).toBeVisible({
      timeout: 10_000,
    });

    await context.close();
  });

  test("shows a chat it started without a reload", async ({ browser }) => {
    // A chat created on the page beside the rail: the rail hears the broadcast
    // and reads the project again.
    const second = {
      id: "e2e-docs-second-chat",
      title: "Q4 headcount",
      lastActivityAt: EXISTING_CHAT.lastActivityAt,
    };
    let started = false;
    const { context, page } = await open(
      browser,
      `/dashboard/coder/${PROJECT_ID}`,
      async (target) => {
        await target.route(/\/api\/chat\/sessions$/, (route) => {
          if (route.request().method() !== "POST") return route.fallback();
          started = true;
          return route.fulfill({ json: { session: { id: second.id } } });
        });
        // The rail lists the chats the sessions endpoint answers, so that is the
        // list that has to grow once one is started.
        await target.route(/\/api\/chat\/sessions\?projectId=/, (route) =>
          route.fulfill({
            json: {
              project: {
                id: PROJECT_ID,
                name: DOCS_PROJECT.name,
                slug: DOCS_PROJECT.slug,
                defaultBranch: "main",
              },
              sessions: started ? [second, EXISTING_CHAT] : [EXISTING_CHAT],
            },
          }),
        );
      },
    );

    const rail = page.locator('[data-slot="docs-drop-zone"]').first();
    await expect(rail.getByRole("link", { name: /Q3 numbers check/ })).toBeVisible();
    await expect(rail.getByRole("link", { name: new RegExp(second.title) })).toHaveCount(0);

    await rail.getByRole("button", { name: "New chat" }).click();

    await expect(rail.getByRole("link", { name: new RegExp(second.title) })).toBeVisible({
      timeout: 10_000,
    });

    await context.close();
  });

  test("renames a document from its row and keeps reading it", async ({ browser }) => {
    const renames: string[] = [];
    const { context, page } = await open(
      browser,
      `/dashboard/coder/${PROJECT_ID}`,
      async (target) => {
        await target.route(/\/api\/files\/rename\?/, (route) => {
          renames.push(route.request().postData() ?? "");
          return route.fulfill({ json: { path: `${DOCS_ROOT}/q4-review.md` } });
        });
      },
    );

    await page.getByRole("button", { name: /^q3-review\.md/ }).click();
    await expect(page).toHaveURL(/[?&]doc=.*q3-review\.md/);

    await page.getByRole("button", { name: "Actions for q3-review.md" }).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    await page.getByLabel("New name").fill("q4-review.md");
    await page.getByRole("button", { name: "Rename" }).click();

    // The reader follows the file it had open, rather than pointing at a name
    // nothing answers to any more.
    await expect(page).toHaveURL(/[?&]doc=.*q4-review\.md/);
    expect(renames.map((body) => JSON.parse(body))).toEqual([
      { path: `${DOCS_ROOT}/q3-review.md`, name: "q4-review.md" },
    ]);

    await context.close();
  });

  test("moves a document into a folder from its row", async ({ browser }) => {
    const moves: string[] = [];
    const { context, page } = await open(
      browser,
      `/dashboard/coder/${PROJECT_ID}`,
      async (target) => {
        await target.route(/\/api\/files\/move\?/, (route) => {
          moves.push(route.request().postData() ?? "");
          return route.fulfill({ json: { path: `${DOCS_ROOT}/plans/q3-review.md` } });
        });
      },
    );

    await page.getByRole("button", { name: "Actions for q3-review.md" }).click();
    await page.getByRole("menuitem", { name: "Move to" }).click();

    // The picker lists the folders of the project, and the move lands in the
    // one the user walked into.
    await page.getByRole("button", { name: "plans" }).click();
    await page.getByRole("button", { name: "Move here" }).click();

    await expect(page.getByRole("button", { name: "Move here" })).toHaveCount(0);
    expect(moves.map((body) => JSON.parse(body))).toEqual([
      { path: `${DOCS_ROOT}/q3-review.md`, dir: `${DOCS_ROOT}/plans` },
    ]);

    await context.close();
  });

  test("deletes a document from its row, and the reader lets go of it", async ({ browser }) => {
    const deletes: string[] = [];
    const { context, page } = await open(
      browser,
      `/dashboard/coder/${PROJECT_ID}`,
      async (target) => {
        await target.route(/\/api\/files\/delete\?/, (route) => {
          deletes.push(route.request().postData() ?? "");
          return route.fulfill({ json: { path: `${DOCS_ROOT}/q3-review.md` } });
        });
      },
    );

    await page.getByRole("button", { name: /^q3-review\.md/ }).click();
    await expect(page).toHaveURL(/[?&]doc=.*q3-review\.md/);

    await page.getByRole("button", { name: "Actions for q3-review.md" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();

    await expect(page).toHaveURL(new RegExp(`/dashboard/coder/${PROJECT_ID}$`));
    expect(deletes.map((body) => JSON.parse(body))).toEqual([
      { path: `${DOCS_ROOT}/q3-review.md` },
    ]);

    await context.close();
  });
});
