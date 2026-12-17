import { expect, test, type Browser, type Page } from "@playwright/test";

import { gotoAndSettle, sessionContext } from "./utils";
import {
  GITHUB_NEW_CHAT_ID,
  GITHUB_PROJECT,
  GITHUB_PROJECT_ID,
  GITHUB_REPO,
  mockGithubProject,
  type GithubProjectMockOptions,
} from "./coder-issues-mocks";

/**
 * A code project whose remote is a public GitHub repository, end to end.
 *
 * The rail lists its issues and pull requests, the pane shows the one that is
 * open with Saale's triage, and the buttons hand the thread to a chat.
 */

async function open(browser: Browser, path: string, options: GithubProjectMockOptions = {}) {
  const context = await sessionContext(browser);
  const page = await context.newPage();
  const mock = await mockGithubProject(page, options);
  await gotoAndSettle(page, path);
  return { context, page, ...mock };
}

/** The rail's row for an issue or pull request, by its title. */
function railRow(page: Page, title: string) {
  return page.getByRole("button", { name: new RegExp(title) }).first();
}

test.describe("code project github rail", () => {
  test("offers issues and pull requests as rows in the sidebar", async ({ browser }) => {
    const { context, page } = await open(browser, `/dashboard/coder/${GITHUB_PROJECT_ID}`);

    await expect(page.getByText(GITHUB_PROJECT.name).first()).toBeVisible();
    await expect(page.getByRole("button", { name: /^Issues/ }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: /^Pull requests/ }).first()).toBeVisible();
    // Threads stay out of the rail until they are pinned.
    await expect(railRow(page, "Uploads fail on a flaky connection")).toHaveCount(0);
    await expect(page.getByText("acme/saale").first()).toBeVisible();
    // The project's chats share the rail, under the GitHub rows.
    await expect(page.getByRole("link", { name: /Fix uploads/ })).toBeVisible();

    await context.close();
  });

  test("opens an issue from its list with body, comments and triage", async ({ browser }) => {
    const { context, page } = await open(browser, `/dashboard/coder/${GITHUB_PROJECT_ID}`);
    await page
      .getByRole("button", { name: /^Issues/ })
      .first()
      .click();
    await expect(page).toHaveURL(/\?list=issues$/);
    await railRow(page, "Uploads fail on a flaky connection").click();

    await expect(page).toHaveURL(/\?thread=issue-4$/);
    await expect(
      page.getByRole("heading", { name: "Uploads fail on a flaky connection" }),
    ).toBeVisible();
    await expect(page.getByText("A dropped chunk is never retried.")).toBeVisible();
    await expect(page.getByText("Same on mobile data.")).toBeVisible();
    await expect(
      page.getByText("The upload client gives up after the first dropped chunk."),
    ).toBeVisible();
    await expect(page.getByText("Retry dropped chunks with backoff.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Approve fix" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Start chat" })).toBeVisible();

    await context.close();
  });

  test("starts a chat on the approved fix with the triage in its first message", async ({
    browser,
  }) => {
    const { context, page, messages } = await open(
      browser,
      `/dashboard/coder/${GITHUB_PROJECT_ID}?thread=issue-4`,
    );
    await expect(page.getByRole("button", { name: "Approve fix" })).toBeVisible();

    await page.getByRole("button", { name: "Approve fix" }).click();

    await expect(page).toHaveURL(
      new RegExp(`/dashboard/coder/${GITHUB_PROJECT_ID}/${GITHUB_NEW_CHAT_ID}$`),
    );
    await expect.poll(() => messages[0]?.content).toContain("Uploads fail on a flaky connection");
    expect(messages[0]?.content).toContain("Retry dropped chunks with backoff.");
    expect(messages[0]?.content).toContain("The user approved that approach.");
    await context.close();
  });

  test("keeps an issue outside the label filter unread until asked", async ({ browser }) => {
    const { context, page, triagePosts } = await open(
      browser,
      `/dashboard/coder/${GITHUB_PROJECT_ID}?thread=issue-4`,
      { triage: "none", triageLabels: ["bug"], issueLabels: ["docs"] },
    );

    await expect(page.getByText('Auto-triage only reads issues labelled "bug".')).toBeVisible();
    await expect(page.getByText("Saale is reading this issue…")).toHaveCount(0);

    await page.getByRole("button", { name: "Triage with Saale" }).click();
    await expect.poll(() => triagePosts.length).toBe(1);
    await expect(page.getByText("Saale is reading this issue…")).toBeVisible();
    await context.close();
  });

  test("opens a pull request without a triage card", async ({ browser }) => {
    const { context, page } = await open(
      browser,
      `/dashboard/coder/${GITHUB_PROJECT_ID}?thread=pr-9`,
    );

    await expect(page.getByText("Pull request #9")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Guard the upload session" })).toBeVisible();
    await expect(page.locator('[aria-label="Triage"]')).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Start chat" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Approve fix" })).toHaveCount(0);

    await context.close();
  });

  test("offers a triage on request while auto-triage is off", async ({ browser }) => {
    const { context, page, triagePosts } = await open(
      browser,
      `/dashboard/coder/${GITHUB_PROJECT_ID}?thread=issue-4`,
      { triage: "off" },
    );

    await expect(page.getByText("Auto-triage is off for this project.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Approve fix" })).toHaveCount(0);

    await page.getByRole("button", { name: "Triage with Saale" }).click();

    await expect.poll(() => triagePosts.length).toBe(1);
    expect(triagePosts[0]).toEqual({ kind: "issue" });
    await expect(page.getByText("Saale is reading this issue…")).toBeVisible();

    await context.close();
  });

  test("pins an issue to the rail and unpins it from there", async ({ browser }) => {
    const { context, page, pins } = await open(browser, `/dashboard/coder/${GITHUB_PROJECT_ID}`);

    await page
      .getByRole("button", { name: /^Issues/ })
      .first()
      .click();
    await expect(page).toHaveURL(/\?list=issues$/);
    await expect(page.getByRole("button", { name: "All issues on GitHub" })).toHaveAttribute(
      "href",
      "https://github.com/acme/saale/issues",
    );

    await page.getByRole("button", { name: "Pin issue #4" }).click();
    await expect.poll(() => pins.length).toBe(1);
    expect(pins[0]).toMatchObject({
      kind: "issue",
      number: 4,
      title: "Uploads fail on a flaky connection",
    });

    // The pin sits under Issues in the rail and opens the thread.
    const railPin = page.getByRole("button", { name: /Uploads fail on a flaky connection/ });
    await expect(railPin.first()).toBeVisible();
    await railPin.first().click();
    await expect(page).toHaveURL(/\?thread=issue-4$/);
    await expect(
      page.getByRole("heading", { name: "Uploads fail on a flaky connection" }),
    ).toBeVisible();

    await page.getByRole("button", { name: "Unpin issue #4 from the rail" }).click();
    await expect.poll(() => pins.length).toBe(0);
    await expect(railPin).toHaveCount(0);
    await context.close();
  });

  test("pins and unpins an issue from its list row", async ({ browser }) => {
    const { context, page, pins } = await open(browser, `/dashboard/coder/${GITHUB_PROJECT_ID}`);

    await page
      .getByRole("button", { name: /^Issues/ })
      .first()
      .click();
    await page.getByRole("button", { name: "Pin issue #4" }).click();
    await expect.poll(() => pins.length).toBe(1);
    const railUnpin = page.getByRole("button", { name: "Unpin issue #4 from the rail" });
    await expect(railUnpin).toBeVisible();

    await page.getByRole("button", { name: "Unpin issue #4", exact: true }).click();
    await expect.poll(() => pins.length).toBe(0);
    await expect(railUnpin).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Pin issue #4" })).toBeVisible();
    await context.close();
  });

  test("shows a GitHub refusal in the rail", async ({ browser }) => {
    const context = await sessionContext(browser);
    const page = await context.newPage();
    await mockGithubProject(page);
    await page.route(new RegExp(`/api/coder/projects/${GITHUB_PROJECT_ID}/issues$`), (route) =>
      route.fulfill({
        json: {
          repo: GITHUB_REPO,
          threads: [],
          pins: [],
          triage: {
            triageEnabled: true,
            triageModel: GITHUB_PROJECT.triageModel,
            triageLabels: [],
          },
          error: "GitHub is limiting requests right now. Try again in a few minutes.",
        },
      }),
    );

    await gotoAndSettle(page, `/dashboard/coder/${GITHUB_PROJECT_ID}`);

    await expect(
      page.getByText("GitHub is limiting requests right now. Try again in a few minutes.").first(),
    ).toBeVisible();
    await context.close();
  });

  test("lists pull requests and pins one under pull requests", async ({ browser }) => {
    const { context, page, pins } = await open(browser, `/dashboard/coder/${GITHUB_PROJECT_ID}`);

    await page
      .getByRole("button", { name: /^Pull requests/ })
      .first()
      .click();
    await expect(page).toHaveURL(/\?list=pulls$/);
    await expect(page.getByRole("button", { name: "All pull requests on GitHub" })).toHaveAttribute(
      "href",
      "https://github.com/acme/saale/pulls",
    );

    await page.getByRole("button", { name: "Pin pull request #9" }).click();
    await expect.poll(() => pins.length).toBe(1);
    expect(pins[0]).toMatchObject({ kind: "pr", number: 9 });

    await page
      .getByRole("button", { name: /Guard the upload session/ })
      .first()
      .click();
    await expect(page).toHaveURL(/\?thread=pr-9$/);
    await expect(page.getByText("Pull request #9")).toBeVisible();
    await context.close();
  });

  test("saves the auto-triage switch from the project settings", async ({ browser }) => {
    const context = await sessionContext(browser);
    const page = await context.newPage();
    await mockGithubProject(page);
    const patched: Array<Record<string, unknown>> = [];

    await page.route(new RegExp(`/api/coder/projects/${GITHUB_PROJECT_ID}$`), (route) => {
      if (route.request().method() !== "PATCH") return route.fallback();
      patched.push(route.request().postDataJSON() as Record<string, unknown>);
      return route.fulfill({ json: { project: GITHUB_PROJECT } });
    });
    await page.route(/\/api\/coder\/projects$/, (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      return route.fulfill({
        json: {
          projects: [
            {
              id: GITHUB_PROJECT_ID,
              name: GITHUB_PROJECT.name,
              slug: GITHUB_PROJECT.slug,
              repoPath: GITHUB_PROJECT.repoPath,
              defaultBranch: "main",
              kind: "code",
              chatMode: "worktree",
              worktreeCount: 0,
              chatCount: 1,
              lastActivityAt: "2026-01-01T09:00:00.000Z",
              chats: [],
            },
          ],
        },
      });
    });

    await gotoAndSettle(page, "/dashboard/coder");
    await page.locator('[aria-label^="Actions for"]:visible').first().click();
    await page.getByRole("menuitem", { name: "Project settings" }).click();
    await page.locator('[role="tab"]:visible', { hasText: "GitHub" }).first().click();

    // The project is already on, so the save turns it off and keeps its model.
    const toggle = page.getByRole("switch", { name: "Auto-triage new issues" });
    await expect(toggle).toBeChecked();
    await toggle.click();
    const limit = page.locator("#project-triage-timeout");
    await expect(limit).toHaveValue("15");
    await limit.fill("30");
    await page.locator("#project-triage-labels").fill("bug, needs triage");
    await page.locator("button:visible", { hasText: "Save" }).first().click();

    await expect.poll(() => patched.length).toBe(1);
    expect(patched[0]?.triageEnabled).toBe(false);
    expect(patched[0]?.triageModel).toBe("anthropic:claude-sonnet-4");
    expect(patched[0]?.triageTimeoutMinutes).toBe(30);
    expect(patched[0]?.triageLabels).toEqual(["bug", "needs triage"]);
    await context.close();
  });
});
