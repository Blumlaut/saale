import { test, expect, type Page } from "@playwright/test";

import {
  createChatSession,
  discardChatSessions,
  gotoAndSettle,
  sessionContext,
  settle,
} from "./utils";

/**
 * Mobile content-fit guardrails.
 *
 * The overflow suite proves nothing escapes the viewport; this one proves the
 * *content* stays legible at phone widths. Each case is a regression that
 * shipped: a model name squeezed to `De…` by inline badges, a calendar title
 * clipped by its own toolbar, and bottom-nav labels that ellipsized at 320px.
 */

const MOBILE = { width: 375, height: 667 };
const SMALL_PHONE = { width: 320, height: 667 };

const MODEL_LIST_BODY = {
  providers: [
    { id: "deepseek", name: "DeepSeek", modelCount: 1, modelsConfigurable: true },
    { id: "opencode-go", name: "OpenCode Go", modelCount: 2, modelsConfigurable: true },
  ],
  models: {
    deepseek: [
      {
        id: "deepseek-reasoner",
        name: "DeepSeek Reasoner",
        reasoning: true,
        vision: true,
        contextWindow: 1000000,
        cost: { input: 1, output: 2 },
      },
    ],
    "opencode-go": [
      {
        id: "deepseek-v4",
        name: "DeepSeek V4",
        reasoning: true,
        vision: true,
        contextWindow: 1000000,
        cost: { input: 1, output: 2 },
      },
      {
        id: "spacex",
        name: "SpaceXAI Grok 5 Preview",
        reasoning: true,
        vision: true,
        contextWindow: 1000000,
        cost: { input: 1, output: 2 },
      },
    ],
  },
  totalModels: 3,
  disabledModels: [],
};

test.describe("mobile content fit", () => {
  test("model names stay readable beside their badges on a phone", async ({ browser }) => {
    const ctx = await sessionContext(browser, { viewport: MOBILE });
    const page = await ctx.newPage();

    // The e2e user has no providers; the list only renders with a stubbed one.
    await page.route("**/api/providers/models*", (route) =>
      route.fulfill({ json: MODEL_LIST_BODY }),
    );
    await page.route(/\/api\/providers(\?.*)?$/, (route) =>
      route.fulfill({
        json: { availableProviders: [], providers: MODEL_LIST_BODY.providers },
      }),
    );

    await gotoAndSettle(page, "/dashboard/settings/models");
    await expect(page.getByText("DeepSeek Reasoner").first()).toBeVisible();

    // Reveal the list, then measure every rendered (visible) model name.
    await page.evaluate(() => {
      for (const el of document.querySelectorAll<HTMLElement>("*")) {
        const cs = getComputedStyle(el);
        if (
          (cs.overflowY === "auto" || cs.overflowY === "scroll") &&
          el.scrollHeight > el.clientHeight + 5
        ) {
          el.scrollTop = el.scrollHeight;
        }
      }
    });
    await settle(page);

    const names = await page.evaluate(() =>
      [...document.querySelectorAll("span.truncate.text-sm")]
        .filter((el) => el.clientWidth > 0)
        .map((el) => ({
          text: (el.textContent ?? "").trim(),
          clientWidth: el.clientWidth,
          scrollWidth: el.scrollWidth,
        })),
    );

    expect(names.map((n) => n.text)).toEqual(
      expect.arrayContaining(["DeepSeek Reasoner", "SpaceXAI Grok 5 Preview"]),
    );
    for (const name of names) {
      expect(
        name.scrollWidth,
        `"${name.text}" is truncated at ${MOBILE.width}px (${name.clientWidth}<${name.scrollWidth})`,
      ).toBeLessThanOrEqual(name.clientWidth + 1);
    }

    await ctx.close();
  });

  test("the chat drawer offers a New Chat action that opens a fresh chat", async ({ browser }) => {
    const ctx = await sessionContext(browser, { viewport: MOBILE });
    const page = await ctx.newPage();

    // Open an existing session so the header (and its drawer trigger) renders.
    const activeId = await createChatSession(page.request, "E2E content-fit session");

    await gotoAndSettle(page, `/dashboard/chat/${activeId}`);
    await page.getByRole("button", { name: "Open navigation" }).first().click();

    const sheet = page.locator('[data-slot="sheet-content"]');
    await expect(sheet.getByRole("heading", { name: "Conversations" })).toBeVisible();

    const newChat = sheet.getByRole("button", { name: "New Chat" });
    await expect(newChat).toBeVisible();
    // The button creates the chat before it navigates to it.
    const created = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" && response.url().endsWith("/api/chat/sessions"),
    );
    await newChat.click();
    expect((await created).ok(), "creating the new chat failed").toBe(true);

    // The route transition is client-side: a dev server can take a while.
    await expect(page).toHaveURL(new RegExp(`/dashboard/chat/(?!${activeId}$)[0-9A-Za-z]{12}$`), {
      timeout: 30_000,
    });
    // The sheet closes with the navigation, not left open over the new chat.
    await expect(sheet).toBeHidden();

    await ctx.close();
  });

  test("a phone lands on the chat list and a row opens its chat", async ({ browser }) => {
    const ctx = await sessionContext(browser, { viewport: MOBILE });
    const page = await ctx.newPage();

    const chatId = await createChatSession(page.request, "E2E landing chat");
    try {
      await gotoAndSettle(page, "/dashboard/chat", { quietNetwork: true });

      // The list is the landing view on a phone; the welcome is the desktop's.
      const row = page
        .locator('[data-slot="session-row"]:visible')
        .filter({ hasText: "E2E landing chat" })
        .first();
      await expect(row).toBeVisible();
      await expect(page.getByRole("heading", { name: "Start a conversation" })).toBeHidden();

      await row.click();
      await expect(page).toHaveURL(new RegExp(`/dashboard/chat/${chatId}$`));
      await expect(page.locator('button[aria-label="Send message"]')).toBeVisible();
    } finally {
      await discardChatSessions(page.request, [chatId]);
      await ctx.close();
    }
  });

  test("the drawer keeps every area inside the sheet on a 320px phone", async ({ browser }) => {
    const ctx = await sessionContext(browser, { viewport: SMALL_PHONE });
    const page = await ctx.newPage();

    try {
      // A fresh install's layout: every area the drawer has to place.
      await page.request.patch("/api/settings/sidebar-nav", { data: { items: null } });
      await gotoAndSettle(page, "/dashboard/calendar");
      await page.getByRole("button", { name: "Open navigation" }).click();

      const areas = await page.getByRole("navigation", { name: "Areas" }).evaluate((nav) => {
        const box = nav.getBoundingClientRect();
        return {
          items: [...nav.querySelectorAll("a")].map((link) => {
            const cell = link.getBoundingClientRect();
            return {
              name: (link.textContent ?? "").trim(),
              outside: cell.left < box.left - 0.5 || cell.right > box.right + 0.5,
            };
          }),
        };
      });

      expect(areas.items.length).toBeGreaterThan(0);
      for (const item of areas.items) {
        expect(item.name, "an area without a label").not.toBe("");
        expect(item.outside, `"${item.name}" does not fit the drawer`).toBe(false);
      }
    } finally {
      await ctx.close();
    }
  });

  test("the drawer starts at the wordmark, with the close button beside it", async ({
    browser,
  }) => {
    const ctx = await sessionContext(browser, { viewport: MOBILE });
    const page = await ctx.newPage();

    try {
      await gotoAndSettle(page, "/dashboard/calendar");
      await page.getByRole("button", { name: "Open navigation" }).click();

      const sheet = page.locator('[data-slot="sheet-content"]:visible').last();
      const brand = sheet.locator('[data-slot="drawer-brand"]');
      const wordmark = brand.getByRole("link").first();
      await expect(wordmark).toBeVisible();

      const box = await sheet.boundingBox();
      const mark = await wordmark.boundingBox();
      expect(box).not.toBeNull();
      expect(mark).not.toBeNull();
      if (!box || !mark) return;

      expect(mark.y - box.y).toBeLessThan(12);
      expect(mark.y + mark.height).toBeLessThanOrEqual(box.y + 48 + 0.5);

      // The close button shares the row and clears the wordmark.
      const close = await sheet.locator('[data-slot="sheet-close"]').boundingBox();
      expect(close).not.toBeNull();
      if (!close) return;
      expect(close.x).toBeGreaterThanOrEqual(mark.x + mark.width);
      expect(close.y).toBeGreaterThanOrEqual(box.y);
      expect(close.y + close.height).toBeLessThanOrEqual(box.y + 48 + 0.5);

      await sheet.locator('[data-slot="sheet-close"]').click();
      await expect(sheet).toBeHidden();
    } finally {
      await ctx.close();
    }
  });

  test("a long page title truncates instead of overflowing a 320px phone", async ({ browser }) => {
    const ctx = await sessionContext(browser, { viewport: SMALL_PHONE });
    const page = await ctx.newPage();

    try {
      await page.request.patch("/api/settings/sidebar-nav", { data: { items: null } });
      await gotoAndSettle(page, "/dashboard/calendar");

      const calendarTitle = await visibleLabelOverflow(page, "h2");
      const truncatedTitle = calendarTitle.find((l) => /\d{4}/.test(l.text));
      expect(
        truncatedTitle,
        `calendar title truncated: ${JSON.stringify(truncatedTitle)}`,
      ).toBeUndefined();
    } finally {
      await ctx.close();
    }
  });
});

/** Visible elements matching `selector` whose text is ellipsized. */
async function visibleLabelOverflow(page: Page, selector: string) {
  return page.evaluate((sel) => {
    return [...document.querySelectorAll(sel)]
      .filter((el) => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1)
      .map((el) => ({
        text: (el.textContent ?? "").trim(),
        clientWidth: el.clientWidth,
        scrollWidth: el.scrollWidth,
      }));
  }, selector);
}
