import { test, expect, type Page } from "@playwright/test";

import { newId } from "@/lib/ids";
import { WORKTREE_KEPT_CODE } from "@/lib/coder/force-delete";
import { withDb } from "./db";
import {
  E2E_EMAIL,
  createChatSession,
  discardChatSessions,
  gotoAndSettle,
  sessionContext,
} from "./utils";

/**
 * The archive's fold in the chat list.
 *
 * A chat that is put away leaves the list and sits behind one fold at the
 * bottom, where it can be read and (unless it is a project chat) brought back.
 * The fixtures come through the real API where it can produce them, and from
 * the database where a model run would be needed to archive a project chat.
 */

// Unique per test: the workers run in parallel against one account, and a row
// locator matches by title.
const KEPT_CHAT = "e2e archived chat";
const PHONE_CHAT = "e2e archived chat on a phone";
const PROJECT_NAME = "e2e archive project";
const PROJECT_SLUG = "e2e-archive-project";
const PROJECT_CHAT = "e2e archived project chat";
const FAILED_CHAT = "e2e archive failed chat";

/** The suite user's id, so a seeded row belongs to the account the specs use. */
async function e2eUserId(): Promise<string> {
  return withDb(async (db) => {
    const user = await db.user.findFirst({ where: { email: E2E_EMAIL }, select: { id: true } });
    if (!user) throw new Error(`e2e: no ${E2E_EMAIL} row in the database`);
    return user.id;
  });
}

/** A project chat that was archived: no checkout of its own to seed. */
async function seedArchivedProjectChat(
  userId: string,
): Promise<{ projectId: string; chatId: string }> {
  return withDb(async (db) => {
    const project = await db.coderProject.create({
      data: {
        id: newId(),
        userId,
        name: PROJECT_NAME,
        slug: PROJECT_SLUG,
        repoPath: `projects/${PROJECT_SLUG}`,
      },
    });
    const chat = await db.chatSession.create({
      data: {
        id: newId(),
        userId,
        title: PROJECT_CHAT,
        titleSource: "user",
        projectId: project.id,
        archivedAt: new Date(),
        lastActivityAt: new Date(),
      },
    });
    return { projectId: project.id, chatId: chat.id };
  });
}

/** A chat whose last archive stopped on a checkout holding work nobody else has. */
async function seedFailedArchiveChat(userId: string): Promise<string> {
  return withDb(async (db) => {
    const chat = await db.chatSession.create({
      data: {
        id: newId(),
        userId,
        title: FAILED_CHAT,
        titleSource: "user",
        archiveError:
          "The branch wt/c-e2e has work that has not been pushed yet. Push it first, or delete the chat anyway.",
        archiveErrorCode: WORKTREE_KEPT_CODE,
        lastActivityAt: new Date(),
      },
    });
    return chat.id;
  });
}

/** The row a title sits in, as the eye sees it. */
function row(page: Page, title: string) {
  return page.locator('[data-slot="session-row"]:visible').filter({ hasText: title }).first();
}

/** The fold's trigger, whose label follows what it will do. */
function fold(page: Page) {
  return page.getByRole("button", { name: /archived chats/i }).first();
}

/** A row's action menu, which sits behind a hover state on pointer devices. */
async function openRowMenu(page: Page, title: string) {
  await row(page, title).hover();
  await page
    .getByRole("button", { name: `Actions for ${title}` })
    .first()
    .click();
}

test.describe("chat archive", () => {
  let userId: string;
  const seeded: string[] = [];
  const projects: string[] = [];

  test.beforeAll(async () => {
    userId = await e2eUserId();
    // A run that died left its project, and the slug is taken.
    await withDb((db) => db.coderProject.deleteMany({ where: { userId, slug: PROJECT_SLUG } }));
  });

  test.afterEach(async ({ request }) => {
    await discardChatSessions(request, seeded.splice(0, seeded.length));
    // A project takes its chats with it, so only what this test made goes: a
    // sibling is working in its own project.
    const gone = projects.splice(0, projects.length);
    if (gone.length > 0) {
      await withDb((db) => db.coderProject.deleteMany({ where: { id: { in: gone } } }));
    }
  });

  test("archives a chat from its row menu and brings it back from the fold", async ({
    browser,
  }) => {
    const ctx = await sessionContext(browser, { viewport: { width: 768, height: 900 } });
    const page = await ctx.newPage();
    try {
      const id = await createChatSession(ctx.request, KEPT_CHAT);
      seeded.push(id);

      await gotoAndSettle(page, "/dashboard/chat");
      await expect(row(page, KEPT_CHAT)).toBeVisible({ timeout: 20_000 });

      await openRowMenu(page, KEPT_CHAT);
      await page.getByRole("menuitem", { name: "Archive chat" }).click();

      // The list lets it go, and the fold takes up the room it left.
      await expect(row(page, KEPT_CHAT)).toHaveCount(0, { timeout: 20_000 });
      await expect(fold(page)).toBeVisible();

      await fold(page).click();
      await expect(row(page, KEPT_CHAT)).toBeVisible();

      await openRowMenu(page, KEPT_CHAT);
      await page.getByRole("menuitem", { name: "Unarchive chat" }).click();

      // Read afresh, so the fold starts shut and only the list itself can put
      // the row on screen. Siblings archive chats of their own in parallel, so
      // the fold's own count says nothing about this one.
      await gotoAndSettle(page, "/dashboard/chat");
      await expect(row(page, KEPT_CHAT)).toBeVisible({ timeout: 20_000 });
    } finally {
      await ctx.close();
    }
  });

  test("reads an archived project chat and offers no way back", async ({ browser }) => {
    const { projectId, chatId } = await seedArchivedProjectChat(userId);
    projects.push(projectId);

    const ctx = await sessionContext(browser, { viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    try {
      await gotoAndSettle(page, `/dashboard/coder/${projectId}`);
      await fold(page).click();
      await expect(row(page, PROJECT_CHAT)).toBeVisible({ timeout: 20_000 });

      await openRowMenu(page, PROJECT_CHAT);
      await expect(page.getByRole("menuitem", { name: "Unarchive chat" })).toHaveCount(0);
      await page.keyboard.press("Escape");

      // The conversation still opens: it is what the archive is for. Its
      // checkout went with the archive, so there is no composer any more.
      await row(page, PROJECT_CHAT).locator("a").first().click();
      await page.waitForURL(`**/dashboard/coder/${projectId}/${chatId}`);
      await expect(page.getByText("This chat is archived")).toBeVisible({ timeout: 20_000 });
      await expect(page.getByPlaceholder("Message Saale...")).toHaveCount(0);
    } finally {
      await ctx.close();
    }
  });

  test("says why a chat stayed and archives it once the discard is confirmed", async ({
    browser,
  }) => {
    const id = await seedFailedArchiveChat(userId);
    seeded.push(id);

    const ctx = await sessionContext(browser, { viewport: { width: 768, height: 900 } });
    const page = await ctx.newPage();
    try {
      await gotoAndSettle(page, "/dashboard/chat");
      // The row that came back from a stopped archive still says why.
      const mark = page.getByRole("button", { name: `Archive failed for ${FAILED_CHAT}` }).first();
      await expect(mark).toBeVisible({ timeout: 20_000 });

      await mark.click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog.getByText("This chat was not archived")).toBeVisible();
      await expect(dialog.getByText(/work that has not been pushed yet/)).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Archive anyway" })).toBeVisible();

      // The confirmed retry discards the checkout and puts the chat away.
      await dialog.getByRole("button", { name: "Archive anyway" }).click();
      await expect(row(page, FAILED_CHAT)).toHaveCount(0, { timeout: 20_000 });
      await expect(fold(page)).toBeVisible();
    } finally {
      await ctx.close();
    }
  });

  test("keeps the fold inside a phone's width", async ({ browser }) => {
    const ctx = await sessionContext(browser, { viewport: { width: 375, height: 667 } });
    const page = await ctx.newPage();
    try {
      const id = await createChatSession(ctx.request, PHONE_CHAT);
      seeded.push(id);
      await ctx.request.post("/api/chat/sessions/archive", {
        data: { ids: [id], archived: true },
      });
      // The request marks the chat; the runner puts it away in the background.
      await expect
        .poll(
          async () => {
            const response = await ctx.request.get("/api/chat/sessions?archived=1");
            if (!response.ok()) return false;
            const body = (await response.json()) as { sessions: Array<{ id: string }> };
            return body.sessions.some((session) => session.id === id);
          },
          { timeout: 20_000 },
        )
        .toBe(true);

      await gotoAndSettle(page, "/dashboard/chat");
      // Phones keep the list behind the drawer's trigger.
      await page.getByRole("button", { name: "Open navigation" }).click();
      await fold(page).click();
      await expect(row(page, PHONE_CHAT)).toBeVisible({ timeout: 20_000 });

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
    } finally {
      await ctx.close();
    }
  });
});
