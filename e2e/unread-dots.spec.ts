import { test, expect, type Page } from "@playwright/test";

import { newId } from "@/lib/ids";
import { withDb } from "./db";
import {
  E2E_EMAIL,
  createChatSession,
  discardChatSessions,
  gotoAndSettle,
  sessionContext,
} from "./utils";

/**
 * The unread dot.
 *
 * A chat whose lastActivityAt is newer than its lastSeenAt wears a dot in the
 * chat list, and a project whose chats hold one wears a dot on its row. The
 * seeded rows stand in for what the API cannot produce without a model run:
 * a chat with activity the user has not seen.
 */

// Unique per test: the workers run in parallel against one account, and a row
// locator matches by title.
const UNREAD_CHAT_A = "e2e unread dot chat a";
const UNREAD_CHAT_B = "e2e unread dot chat b";
const READ_CHAT = "e2e read dot chat";
const PROJECT_SLUG = "e2e-unread-project";
const PROJECT_NAME = "e2e unread project";
const PROJECT_CHAT = "e2e unread project chat";

/** The suite user's id, so seeded rows belong to the account the specs sign in as. */
async function e2eUserId(): Promise<string> {
  return withDb(async (db) => {
    const user = await db.user.findFirst({ where: { email: E2E_EMAIL }, select: { id: true } });
    if (!user) throw new Error(`e2e: no ${E2E_EMAIL} row in the database`);
    return user.id;
  });
}

/** A chat with activity nobody has seen: the state a watcher fire leaves behind. */
async function seedUnreadChat(userId: string, title: string, projectId?: string): Promise<string> {
  return withDb(async (db) => {
    const chat = await db.chatSession.create({
      data: {
        id: newId(),
        userId,
        title,
        titleSource: "user",
        lastActivityAt: new Date(),
        lastSeenAt: null,
        ...(projectId ? { projectId } : {}),
      },
    });
    return chat.id;
  });
}

/** The row's dot, as the accessibility tree names it. */
function unreadDot(page: Page, title: string) {
  // The list renders in more than one place on screen; the first is the one the eye lands on.
  return page
    .locator('[data-slot="session-row"]')
    .filter({ hasText: title })
    .locator('[role="img"][aria-label="Unread"]')
    .first();
}

test.describe("unread dots", () => {
  let userId: string;
  const seeded: string[] = [];
  // Each test owns the project it made, so a parallel sibling's cleanup cannot
  // remove it out from under the row assertion.
  const projects: string[] = [];

  test.beforeAll(async () => {
    userId = await e2eUserId();
  });

  test.afterEach(async ({ request }) => {
    await discardChatSessions(request, seeded.splice(0, seeded.length));
    const gone = projects.splice(0, projects.length);
    if (gone.length > 0) {
      await withDb((db) => db.coderProject.deleteMany({ where: { id: { in: gone } } }));
    }
  });

  test("a chat with unseen activity wears a dot, a read chat does not", async ({
    browser,
    request,
  }) => {
    const unreadId = await seedUnreadChat(userId, UNREAD_CHAT_A);
    seeded.push(unreadId);
    // A chat made through the API starts read: no dot before its first message.
    const readId = await createChatSession(request, READ_CHAT);
    seeded.push(readId);

    const ctx = await sessionContext(browser);
    const page = await ctx.newPage();
    try {
      await gotoAndSettle(page, "/dashboard/chat");

      await expect(unreadDot(page, UNREAD_CHAT_A)).toBeVisible({ timeout: 20_000 });
      await expect(unreadDot(page, READ_CHAT)).toHaveCount(0);
    } finally {
      await ctx.close();
    }
  });

  test("opening the chat clears its dot without a reload", async ({ browser }) => {
    const unreadId = await seedUnreadChat(userId, UNREAD_CHAT_B);
    seeded.push(unreadId);

    const ctx = await sessionContext(browser);
    const page = await ctx.newPage();
    try {
      await gotoAndSettle(page, "/dashboard/chat");
      await expect(unreadDot(page, UNREAD_CHAT_B)).toBeVisible({ timeout: 20_000 });

      // Opening the chat reports it seen, which broadcasts to every list.
      await page
        .locator('[data-slot="session-row"]:visible')
        .filter({ hasText: UNREAD_CHAT_B })
        .locator("a")
        .first()
        .click();
      await page.waitForURL(`**/dashboard/chat/${unreadId}`);

      await expect(unreadDot(page, UNREAD_CHAT_B)).toHaveCount(0, { timeout: 20_000 });
    } finally {
      await ctx.close();
    }
  });

  test("a project row wears a dot while one of its chats is unread", async ({ browser }) => {
    const projectId = await withDb(async (db) => {
      // Clear what a failed earlier run left, not a sibling's live fixture.
      await db.coderProject.deleteMany({ where: { userId, slug: PROJECT_SLUG } });
      const project = await db.coderProject.create({
        data: {
          id: newId(),
          userId,
          name: PROJECT_NAME,
          slug: PROJECT_SLUG,
          repoPath: `projects/${PROJECT_SLUG}`,
        },
      });
      return project.id;
    });
    projects.push(projectId);
    const chatId = await seedUnreadChat(userId, PROJECT_CHAT, projectId);
    seeded.push(chatId);

    const ctx = await sessionContext(browser);
    const page = await ctx.newPage();
    try {
      await gotoAndSettle(page, "/dashboard/coder");
      await expect(
        page
          .locator('[data-slot="project-row"]')
          .filter({ hasText: PROJECT_NAME })
          .locator('[role="img"][aria-label="Unread chats"]'),
      ).toBeVisible({ timeout: 20_000 });
    } finally {
      await ctx.close();
    }
  });
});
