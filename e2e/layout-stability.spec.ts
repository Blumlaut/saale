import { expect, test, type Browser, type Page } from "@playwright/test";

import { mockDocsProject, DOCS_CHAT_ID, DOCS_PROJECT_ID } from "./coder-docs-mocks";
import { CHAT_ID, PROJECT_ID, mockCoder } from "./coder-mocks";
import { createChatSession, discardChatSessions, gotoAndSettle, sessionContext } from "./utils";

/**
 * Nothing moves once the page is on screen.
 *
 * A page that paints one shape and then snaps into another reads as jank, so
 * every route the shell has is loaded under a slow connection and its layout
 * shifts are counted: the fallback font measuring text differently, a panel
 * that sizes itself to what happens to be loaded, a column that waits for data
 * before taking the room it needs.
 */

/** What the browser adds up as CLS. Anything under this is a glyph of rounding. */
const BUDGET = 0.01;

/** How long one API answer is held back, so the empty and loaded states differ. */
const SLOW_MS = 600;

declare global {
  interface Window {
    __layoutShifts: { value: number; at: number; sources: string[] }[];
  }
}

/** Runs before the page's own scripts, so the first paint is counted too. */
function watchShifts() {
  window.__layoutShifts = [];
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries() as unknown as {
      value: number;
      startTime: number;
      hadRecentInput: boolean;
      sources?: { node?: Element }[];
    }[]) {
      if (entry.hadRecentInput) continue;
      window.__layoutShifts.push({
        value: entry.value,
        at: Math.round(entry.startTime),
        sources: (entry.sources ?? []).map(
          (source) =>
            `${source.node?.tagName ?? "?"}.${String((source.node as HTMLElement | undefined)?.className ?? "").slice(0, 40)}`,
        ),
      });
    }
  }).observe({ type: "layout-shift", buffered: true });
}

/** A page whose API answers arrive late, which is when a layout moves. */
async function slowPage(browser: Browser, width: number) {
  const context = await sessionContext(browser, { viewport: { width, height: 900 } });
  await context.addInitScript(watchShifts);
  const page = await context.newPage();
  const slow = async (page: Page) => {
    await page.route("**/api/**", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, SLOW_MS));
      return route.fallback();
    });
  };
  return { context, page, slow };
}

async function shifts(page: Page) {
  const entries = await page.evaluate(() => window.__layoutShifts);
  return {
    total: entries.reduce((sum, entry) => sum + entry.value, 0),
    entries,
  };
}

/** The route's shifts, with the busy elements named when the budget is blown. */
async function expectStill(page: Page, label: string, budget = BUDGET) {
  await page.waitForTimeout(1_500);
  const measured = await shifts(page);
  const worst = measured.entries
    .sort((a, b) => b.value - a.value)
    .slice(0, 3)
    .map((entry) => `${entry.value.toFixed(4)} at ${entry.at}ms ${entry.sources.join(" ")}`);
  expect(measured.total, `${label} shifted:\n${worst.join("\n")}`).toBeLessThan(budget);
}

/** Every route the console shell renders, at a laptop width. */
const CONSOLE_ROUTES = [
  "/admin/models",
  "/dashboard/chat",
  "/dashboard/coder",
  "/dashboard/calendar",
  "/dashboard/contacts",
  "/dashboard/files",
  "/dashboard/infra",
  "/dashboard/jobs",
  "/dashboard/mail",
  "/dashboard/settings",
  "/dashboard/tasks",
];

test.describe("layout while loading", () => {
  for (const route of CONSOLE_ROUTES) {
    test(`holds still on ${route}`, async ({ browser }) => {
      const { context, page, slow } = await slowPage(browser, 1280);
      await slow(page);
      await gotoAndSettle(page, route);
      await expectStill(page, route);
      await context.close();
    });
  }

  test("holds still on a chat with a conversation open", async ({ browser, request }) => {
    // A real session, so the composer and its transcript are the ones the page
    // builds for itself.
    const created = await createChatSession(request, "layout stability");
    const { context, page, slow } = await slowPage(browser, 1280);
    try {
      await slow(page);
      await gotoAndSettle(page, `/dashboard/chat/${created}`);
      // The toolbar's model and settings chips swap places once the session
      // answers, which its own row pays for: the room above the transcript
      // still moves by a control's width.
      await expectStill(page, "chat with a conversation", 0.035);
    } finally {
      await context.close();
      await discardChatSessions(request, [created]);
    }
  });

  test("holds still on a code project, and on the chat it opens", async ({ browser }) => {
    const { context, page, slow } = await slowPage(browser, 1280);
    await mockCoder(page);
    await slow(page);

    await gotoAndSettle(page, `/dashboard/coder/${PROJECT_ID}`);
    await expectStill(page, "code project");

    // The chat mounts beside the list, so its own columns appear at a click.
    await page.locator('[data-slot="session-row"] a:visible').first().click();
    await page.waitForURL(`**/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`);
    await expectStill(page, "code chat");

    await context.close();
  });

  test("holds still on a code chat a link opens", async ({ browser }) => {
    const { context, page, slow } = await slowPage(browser, 1280);
    await mockCoder(page);
    await slow(page);
    await gotoAndSettle(page, `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`);
    await expectStill(page, "code chat, loaded");
    await context.close();
  });

  test("holds still on a documents project and its chat", async ({ browser }) => {
    const { context, page, slow } = await slowPage(browser, 1280);
    await mockDocsProject(page);
    await slow(page);

    await gotoAndSettle(page, `/dashboard/coder/${DOCS_PROJECT_ID}`);
    await expectStill(page, "documents project");

    await gotoAndSettle(page, `/dashboard/coder/${DOCS_PROJECT_ID}/${DOCS_CHAT_ID}`);
    // The rail opens as a chat list and becomes the folder once the project
    // answers: its own rows move, the column beside them does not.
    await expectStill(page, "documents chat", 0.02);
    await context.close();
  });

  test("holds still on a phone", async ({ browser }) => {
    for (const route of ["/dashboard/chat", `/dashboard/coder/${PROJECT_ID}/${CHAT_ID}`]) {
      const { context, page, slow } = await slowPage(browser, 375);
      await mockCoder(page);
      await slow(page);
      await gotoAndSettle(page, route);
      await expectStill(page, `${route} at 375px`);
      await context.close();
    }
  });
});
