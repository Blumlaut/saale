import { expect, test } from "@playwright/test";

import { gotoAndSettle, sessionContext } from "./utils";

const REPOSITORIES = [
  {
    id: "10",
    name: "saale",
    fullName: "acme/saale",
    cloneUrl: "https://github.com/acme/saale.git",
    htmlUrl: "https://github.com/acme/saale",
    isPrivate: false,
    defaultBranch: "main",
  },
  {
    id: "11",
    name: "private-site",
    fullName: "acme/private-site",
    cloneUrl: "https://github.com/acme/private-site.git",
    htmlUrl: "https://github.com/acme/private-site",
    isPrivate: true,
    defaultBranch: "develop",
  },
];

test.describe("picking a GitHub repository when creating a project", () => {
  test("a pick reaches the create call as the clone URL", async ({ browser }) => {
    const ctx = await sessionContext(browser, { viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    const created: unknown[] = [];
    try {
      await page.route("**/api/coder/projects/repositories", (route) =>
        route.fulfill({ json: { repositories: REPOSITORIES } }),
      );
      await page.route("**/api/coder/projects", (route) => {
        if (route.request().method() !== "POST") return route.continue();
        created.push(route.request().postDataJSON());
        return route.fulfill({
          json: {
            project: {
              id: "project-1",
              name: "saale",
              defaultBranch: "main",
              chatMode: "worktree",
            },
          },
        });
      });
      await page.route("**/api/coder/projects/default-branch", (route) =>
        route.fulfill({ json: { branch: "main" } }),
      );

      await gotoAndSettle(page, "/dashboard/coder");
      await page.getByRole("button", { name: "New project" }).click();

      const picker = await page.getByRole("button", { name: "Pick a repository" });
      await expect(picker).toBeVisible();
      await expect(page.getByLabel("Clone URL")).toBeHidden();

      await picker.click();
      await expect(page.getByRole("option", { name: /acme\/saale/ })).toBeVisible();
      await page.screenshot({ path: ".dev/shots/coder-project-picker.png" });
      await page.getByRole("option", { name: /acme\/saale/ }).click();
      await expect(picker).toContainText("acme/saale");

      for (let step = 0; step < 3; step += 1) {
        await page.getByRole("button", { name: "Next", exact: true }).click();
      }
      await page.getByRole("button", { name: "Create project" }).click();

      await expect.poll(() => created.length).toBe(1);
      expect(created[0]).toMatchObject({
        kind: "code",
        cloneUrl: "https://github.com/acme/saale.git",
        name: "saale",
      });
    } finally {
      await ctx.close();
    }
  });

  test("the URL field stays one click away, and back", async ({ browser }) => {
    const ctx = await sessionContext(browser, { viewport: { width: 375, height: 667 } });
    const page = await ctx.newPage();
    try {
      await page.route("**/api/coder/projects/repositories", (route) =>
        route.fulfill({ json: { repositories: REPOSITORIES } }),
      );
      await gotoAndSettle(page, "/dashboard/coder");
      await page.getByRole("button", { name: "New project" }).click();

      await expect(page.getByRole("button", { name: "Pick a repository" })).toBeVisible();
      await page.getByRole("checkbox", { name: "Use a URL instead" }).check();
      await expect(page.getByLabel("Clone URL")).toBeVisible();
      await page.getByRole("checkbox", { name: "Use a URL instead" }).uncheck();
      await expect(page.getByRole("button", { name: "Pick a repository" })).toBeVisible();
    } finally {
      await ctx.close();
    }
  });

  test("shows a skeleton while the repositories load", async ({ browser }) => {
    const ctx = await sessionContext(browser, { viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    try {
      await page.route("**/api/coder/projects/repositories", async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        await route.fulfill({ json: { repositories: REPOSITORIES } });
      });
      await gotoAndSettle(page, "/dashboard/coder");
      await page.getByRole("button", { name: "New project" }).click();

      await expect(page.getByRole("status", { name: "Loading GitHub repositories" })).toBeVisible();
      await expect(page.getByLabel("Clone URL")).toBeHidden();
      await page.getByRole("checkbox", { name: "Use a URL instead" }).check();
      await page.getByLabel("Clone URL").fill("https://github.com/acme/other.git");
      await expect(page.getByRole("status", { name: "Loading GitHub repositories" })).toBeHidden();
      await expect(page.getByRole("button", { name: "Pick a repository" })).toBeHidden();
      await expect(page.getByLabel("Clone URL")).toHaveValue("https://github.com/acme/other.git");
      await expect(page.getByRole("checkbox", { name: "Use a URL instead" })).toBeChecked();
    } finally {
      await ctx.close();
    }
  });
});
