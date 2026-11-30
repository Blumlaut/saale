import { test, expect, type Browser, type Page } from "@playwright/test";

import { VIEWPORTS, createChatSession, sessionContext, settle } from "./utils";

/**
 * Chat viewport guardrail.
 *
 * On phones the chat view owns the whole window (`.full-bleed` in globals.css)
 * instead of floating as a card inside the shell gutter  that gutter is what
 * made a phone show a "window" of dead space around an otherwise edge-to-edge
 * app. Desktop keeps the console gutter and its rounded panels: there is room
 * for both the floating navigation and the view.
 *
 * Both states are asserted directly rather than left to review.
 */

let sessionId = "";

/**
 * The chat view as the eye sees it: the widest visible panel (the conversation
 * surface), the composer's send button, and the floating navigation.
 */
async function measure(page: Page) {
  return page.evaluate(() => {
    const rect = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    };
    const panels = [...document.querySelectorAll(".glass-panel")]
      .filter((el) => el.getBoundingClientRect().width > 0)
      .sort((a, b) => b.getBoundingClientRect().width - a.getBoundingClientRect().width);
    const navs = [...document.querySelectorAll("nav")].filter(
      (el) => el.getBoundingClientRect().width > 0,
    );
    // Bottom bar (fixed, phones) and floating sidebar (desktop) never co-exist.
    const nav = navs.find((el) => getComputedStyle(el).position === "fixed") ?? navs[0];
    const composer = document.querySelector('button[aria-label="Send message"]');
    return {
      surface: panels[0] ? rect(panels[0]) : null,
      radius: panels[0] ? parseFloat(getComputedStyle(panels[0]).borderRadius) : 0,
      nav: nav ? rect(nav) : null,
      composer: composer ? rect(composer) : null,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    };
  });
}

async function openChat(browser: Browser, viewport: { width: number; height: number }) {
  const ctx = await sessionContext(browser, { viewport });
  const page = await ctx.newPage();
  await page.goto(`/dashboard/chat/${sessionId}`, { waitUntil: "domcontentloaded" });
  // The chat surface paints immediately; the message fetch behind it can be
  // slow, so wait for the layout rather than for the network to go quiet.
  await page
    .locator(".glass-panel")
    .filter({ visible: true })
    .first()
    .waitFor({ state: "visible", timeout: 20_000 });
  await settle(page);
  return { ctx, page };
}

test.describe("chat full-bleed layout", () => {
  test.beforeAll(async ({ request }) => {
    sessionId = await createChatSession(request, "full bleed guardrail");
  });

  for (const { name, width, height } of VIEWPORTS) {
    test(`chat view owns the whole window @ ${name}`, async ({ browser }) => {
      const { ctx, page } = await openChat(browser, { width, height });

      try {
        const { surface, radius, nav, composer, viewportWidth, viewportHeight } =
          await measure(page);

        expect(surface, "no chat surface rendered").not.toBeNull();
        expect(surface!.top, "gutter above the chat view").toBeLessThanOrEqual(1);
        expect(viewportWidth - surface!.right, "gutter right of the chat view").toBeLessThanOrEqual(
          1,
        );
        expect(surface!.left, "gutter left of the chat view").toBeLessThanOrEqual(1);
        // A full-bleed surface is square, or its corners would show the page
        // background in the nook of the window edge.
        expect(radius, "the full-bleed chat surface is rounded").toBe(0);

        // An open chat owns the bottom edge: the bar is not rendered at all, so
        // send, attach and the microphone have that strip to themselves.
        expect(composer, "no composer rendered").not.toBeNull();
        expect(nav, "the bottom bar still shares the composer's edge").toBeNull();
        expect(composer!.bottom).toBeLessThanOrEqual(viewportHeight);
        // The composer card keeps its own gutter; what matters is that the bar's
        // height is not reserved under it any more.
        expect(
          viewportHeight - composer!.bottom,
          "the shell still reserves the bar's height under the composer",
        ).toBeLessThanOrEqual(20);
      } finally {
        await ctx.close();
      }
    });
  }

  test("the bar steps aside for a composer, and comes back on a list", async ({ browser }) => {
    const ctx = await sessionContext(browser, { viewport: { width: 375, height: 812 } });
    const page = await ctx.newPage();

    try {
      const bar = page.locator(".mobile-nav");

      // The chat list has no composer at the bottom, so the bar is there.
      await page.goto("/dashboard/chat", { waitUntil: "domcontentloaded" });
      await settle(page);
      await expect(bar).toBeVisible();

      // An open chat has one, so the bar is gone and its room is the composer's.
      await page.goto(`/dashboard/chat/${sessionId}`, { waitUntil: "domcontentloaded" });
      await settle(page);
      await expect(bar).toHaveCount(0);

      // The areas the bar used to carry are one tap away in the chat's sheet.
      await page.getByRole("button", { name: "Open session list" }).click();
      await expect(page.getByRole("navigation", { name: "Areas" })).toBeVisible();
    } finally {
      await ctx.close();
    }
  });

  test("the bottom bar steps aside while typing on a page with inputs", async ({ browser }) => {
    const ctx = await sessionContext(browser, { viewport: { width: 375, height: 812 } });
    const page = await ctx.newPage();

    try {
      await page.goto("/dashboard/contacts", { waitUntil: "domcontentloaded" });
      await settle(page);

      const bar = page.locator(".mobile-nav");
      await expect(bar).toBeVisible();
      const clearance = () =>
        page.evaluate(
          () => window.innerHeight - document.querySelector("main")!.getBoundingClientRect().bottom,
        );

      const idle = await clearance();
      await page.getByRole("textbox", { name: "Search contacts" }).focus();

      // Focus is what raises the phone keyboard, and the bar hides for it.
      await expect(bar).toBeHidden();
      // With the bar gone the page takes its room back, which shows as less
      // clearance under the shell.
      await expect
        .poll(clearance, { message: "the shell still reserves the bar's height" })
        .toBeLessThan(idle - 20);
    } finally {
      await ctx.close();
    }
  });

  test("desktop keeps the console gutter and rounded panels", async ({ browser }) => {
    const { ctx, page } = await openChat(browser, { width: 1280, height: 800 });

    try {
      const { surface, radius, nav, viewportWidth, viewportHeight } = await measure(page);

      // The chat is a card on desktop: spacing from every window edge and
      // rounded corners. Only phones are edge to edge.
      expect(surface!.top, "no spacing above the chat view").toBeGreaterThan(1);
      expect(surface!.left, "no spacing left of the chat view").toBeGreaterThan(1);
      expect(viewportWidth - surface!.right, "no spacing right of the chat view").toBeGreaterThan(
        1,
      );
      expect(viewportHeight - surface!.bottom, "no spacing below the chat view").toBeGreaterThan(1);
      expect(radius, "the desktop chat surface lost its radius").toBeGreaterThan(0);
      // The navigation keeps its own floating margin.
      expect(nav, "no sidebar nav rendered").not.toBeNull();
      expect(nav!.top, "the floating nav lost its margin").toBeGreaterThan(1);
      expect(nav!.left, "the floating nav lost its margin").toBeGreaterThan(1);
    } finally {
      await ctx.close();
    }
  });
});
