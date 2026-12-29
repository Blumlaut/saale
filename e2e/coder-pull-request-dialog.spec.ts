import { test, expect } from "@playwright/test";

import { gotoAndSettle, sessionContext } from "./utils";
import { mockCoderChat } from "./modal-scenarios";

/**
 * The create pull request dialog: generate fills the fields, submit sends what
 * the user left in them, and the pull request opens in a tab of its own. The
 * APIs are stubbed, so the model and gh are out of it; the contract under test
 * is the dialog's.
 */

test.describe("create pull request dialog", () => {
  test("generates a title and body, then creates the pull request as a draft", async ({
    browser,
  }) => {
    const context = await sessionContext(browser, { viewport: { width: 375, height: 667 } });
    const page = await context.newPage();
    await mockCoderChat(page);
    await gotoAndSettle(page, "/dashboard/coder/e2e-project/e2e-coder-chat");

    // The tab lands on a path of this server, so the assertion never waits on
    // a network the test does not control.
    const prUrl = `${new URL(page.url()).origin}/e2e-pull-request-tab`;
    await page.route(/\/pull-request$/, async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      return route.fulfill({
        json: {
          pullRequest: {
            number: 42,
            title: "Add the git actions",
            state: "OPEN",
            url: prUrl,
            draft: true,
            reviewDecision: null,
            checks: null,
          },
        },
      });
    });

    const visible = (selector: string) => page.locator(selector).filter({ visible: true }).first();

    await visible('[aria-label="Open worktree panel"]').click();
    await visible('[aria-label="More git actions"]').click();
    await visible('[role="menuitem"]:has-text("Create pull request")').click();

    const dialog = page.getByRole("dialog", { name: "Create pull request" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Create pull request" })).toBeDisabled();

    await dialog.getByRole("button", { name: "Generate with AI" }).click();
    await expect(dialog.getByLabel("Title")).toHaveValue("Add the git actions");
    await expect(dialog.getByLabel("Pull request description")).toHaveValue(
      "## Changes\n- git actions in the panel",
    );

    await dialog.getByRole("switch", { name: "Create as draft" }).click();

    const popup = context.waitForEvent("page");
    const posted = page.waitForRequest(
      (request) => request.method() === "POST" && request.url().endsWith("/pull-request"),
    );
    await dialog.getByRole("button", { name: "Create pull request" }).click();
    expect((await posted).postDataJSON()).toEqual({
      title: "Add the git actions",
      body: "## Changes\n- git actions in the panel",
      draft: true,
    });
    await expect(dialog).toBeHidden();
    await expect(page.getByText("Pull request opened")).toBeVisible();

    const tab = await popup;
    await expect.poll(() => tab.url(), { timeout: 15_000 }).toBe(prUrl);
    await context.close();
  });

  test("prefills a one-commit branch's title and lets the draft overwrite it", async ({
    browser,
  }) => {
    const context = await sessionContext(browser, { viewport: { width: 375, height: 667 } });
    const page = await context.newPage();
    await mockCoderChat(page);
    await page.route(new RegExp(`/api/coder/sessions/[^/]+/pull-request/suggestion$`), (route) =>
      route.fulfill({ json: { title: "The commit's own title" } }),
    );
    await gotoAndSettle(page, "/dashboard/coder/e2e-project/e2e-coder-chat");

    const visible = (selector: string) => page.locator(selector).filter({ visible: true }).first();

    await visible('[aria-label="Open worktree panel"]').click();
    await visible('[aria-label="More git actions"]').click();
    await visible('[role="menuitem"]:has-text("Create pull request")').click();

    const dialog = page.getByRole("dialog", { name: "Create pull request" });
    await expect(dialog.getByLabel("Title")).toHaveValue("The commit's own title");

    await dialog.getByRole("button", { name: "Generate with AI" }).click();
    await expect(dialog.getByLabel("Title")).toHaveValue("Add the git actions");
    await context.close();
  });

  test("keeps the fields empty and shows the error when generation fails", async ({ browser }) => {
    const context = await sessionContext(browser, { viewport: { width: 375, height: 667 } });
    const page = await context.newPage();
    await mockCoderChat(page);
    await page.route(new RegExp(`/api/coder/sessions/[^/]+/pull-request/generate$`), (route) =>
      route.fulfill({ status: 502, json: { error: "The model did not answer with a draft." } }),
    );
    await gotoAndSettle(page, "/dashboard/coder/e2e-project/e2e-coder-chat");

    const visible = (selector: string) => page.locator(selector).filter({ visible: true }).first();

    await visible('[aria-label="Open worktree panel"]').click();
    await visible('[aria-label="More git actions"]').click();
    await visible('[role="menuitem"]:has-text("Create pull request")').click();

    const dialog = page.getByRole("dialog", { name: "Create pull request" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Generate with AI" }).click();

    await expect(page.getByText("Could not generate a draft")).toBeVisible();
    await expect(dialog.getByLabel("Title")).toHaveValue("");
    await expect(dialog.getByRole("button", { name: "Create pull request" })).toBeDisabled();
    await context.close();
  });
});
