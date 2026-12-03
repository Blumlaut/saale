import path from "node:path";

import { expect, test, type APIRequestContext, type Browser, type Page } from "@playwright/test";

import { createChatSession, discardChatSessions, gotoAndSettle, sessionContext } from "./utils";

/**
 * A formula is drawn by KaTeX, from a chunk and a stylesheet that load on
 * demand. What has to hold in a real browser: the formula becomes type, money
 * in prose stays prose, a callout loses its marker, and nothing widens the
 * transcript on a phone.
 *
 * Mocked messages: what is under test is the rendering, not a model.
 */

const SHOTS = path.resolve(".dev/shots");

const INLINE = "Euler: $e^{i\\pi} = -1$ is the short version.";
const WIDE =
  "$$\\sum_{k=1}^{n} \\frac{1}{k^2} = \\frac{\\pi^2}{6} \\quad \\text{when } n \\to \\infty$$";
const LONE = "$\\int_0^1 x^2 \\, dx = \\frac{1}{3}$";
const MONEY = "It costs $5 and goes to $10 today, or $5-$10 for the small one.";
const BROKEN = "Broken: $\\frac{1}{2$";

const ANSWER = [
  INLINE,
  "",
  WIDE,
  "",
  LONE,
  "",
  MONEY,
  "",
  "> [!WARNING]",
  "> The deploy queue is stuck behind a failing job.",
  "",
  "Shell keeps its dollars: `echo $HOME` and $PATH.",
  "",
  "```sh",
  "echo $HOME",
  "```",
  "",
  BROKEN,
].join("\n");

let sessionId = "";

test.beforeAll(async ({ request }: { request: APIRequestContext }) => {
  sessionId = await createChatSession(request, "math");
});

test.afterAll(async ({ request }: { request: APIRequestContext }) => {
  await discardChatSessions(request, [sessionId]);
});

async function openChat(
  browser: Browser,
  options: { width: number; height: number; dark?: boolean },
): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await sessionContext(browser, {
    viewport: { width: options.width, height: options.height },
    colorScheme: options.dark ? "dark" : "light",
  });
  const page = await context.newPage();
  const messages = [
    {
      id: "u1",
      role: "user",
      content: "How does this integrate?",
      thinking: undefined,
      toolCalls: undefined,
      parentMessageId: undefined,
      createdAt: new Date(Date.UTC(2026, 0, 1, 12)).toISOString(),
      attachments: undefined,
    },
    {
      id: "a1",
      role: "assistant",
      content: ANSWER,
      thinking: undefined,
      toolCalls: undefined,
      parentMessageId: undefined,
      createdAt: new Date(Date.UTC(2026, 0, 1, 12, 1)).toISOString(),
      attachments: undefined,
    },
  ];
  await page.route(/\/api\/chat\/sessions\/[^/]+\/messages$/, (route) =>
    route.fulfill({ json: { messages, queuedMessages: [], session: { title: "math" } } }),
  );
  await gotoAndSettle(page, `/dashboard/chat/${sessionId}`);

  const bubble = page.locator("[data-quoteable]").last();
  await expect(bubble).toContainText("Euler:", { timeout: 20_000 });
  return { page, close: () => context.close() };
}

/** How far the transcript's content reaches past its own width. */
function overflow(page: Page): Promise<number> {
  return page.evaluate(() => {
    const el = document.querySelector<HTMLElement>("[data-transcript]");
    if (!el) throw new Error("the transcript is not on the page");
    return el.scrollWidth - el.clientWidth;
  });
}

test.describe("math in a message", () => {
  for (const mode of ["light", "dark"] as const) {
    test(`typesets formulas in place in ${mode} mode`, async ({ browser }) => {
      const { page, close } = await openChat(browser, {
        width: 1000,
        height: 1600,
        dark: mode === "dark",
      });
      try {
        const bubble = page.locator("[data-quoteable]").last();
        // KaTeX arrives after the text: the message is drawn without it first.
        await expect(bubble.locator(".katex")).toHaveCount(3, { timeout: 30_000 });
        await expect(bubble.locator(".katex-display")).toHaveCount(2);

        // The stylesheet reached the page, not just the markup.
        const family = await bubble
          .locator(".katex .mord")
          .first()
          .evaluate((el) => getComputedStyle(el).fontFamily);
        expect(family).toContain("KaTeX_Main");

        // A formula that does not parse stays readable instead of vanishing.
        await expect(bubble.locator(".katex-error")).toHaveCount(1);
        await expect(bubble).toContainText("\\frac{1}{2");

        await page.screenshot({ path: path.join(SHOTS, `math-${mode}.png`) });
        expect(await overflow(page)).toBeLessThanOrEqual(1);
      } finally {
        await close();
      }
    });
  }

  test("leaves money and code alone", async ({ browser }) => {
    const { page, close } = await openChat(browser, { width: 1000, height: 1600 });
    try {
      const bubble = page.locator("[data-quoteable]").last();
      await expect(bubble.locator(".katex")).toHaveCount(3, { timeout: 30_000 });

      // The prose paragraph, found by what it says, carries no formula at all.
      const money = bubble.locator("p", { hasText: "It costs" });
      await expect(money).toHaveText(MONEY);
      await expect(money.locator(".katex")).toHaveCount(0);

      const inlineCode = bubble.locator("code", { hasText: "$HOME" }).first();
      await expect(inlineCode).toBeVisible();
      await expect(inlineCode.locator(".katex")).toHaveCount(0);
      await expect(bubble.locator("pre")).toContainText("echo $HOME");
    } finally {
      await close();
    }
  });

  test("draws a GitHub alert as a callout", async ({ browser }) => {
    const { page, close } = await openChat(browser, { width: 1000, height: 1600 });
    try {
      const alert = page.locator("[data-quoteable]").last().locator(".markdown-alert");
      await expect(alert).toBeVisible();
      await expect(alert).toContainText("Warning");
      await expect(alert).toContainText("The deploy queue is stuck behind a failing job.");
      await expect(alert).not.toContainText("[!WARNING]");
    } finally {
      await close();
    }
  });

  test("fits a phone", async ({ browser }) => {
    const { page, close } = await openChat(browser, { width: 375, height: 800 });
    try {
      const bubble = page.locator("[data-quoteable]").last();
      await expect(bubble.locator(".katex-display")).toHaveCount(2, { timeout: 30_000 });
      expect(await overflow(page)).toBeLessThanOrEqual(1);

      // A wide equation scrolls inside its own line instead of the message.
      const display = page.locator(".katex-display").first();
      const box = await display.boundingBox();
      expect(box?.width ?? 0).toBeLessThanOrEqual(375);
      await page.screenshot({ path: path.join(SHOTS, "math-375.png") });
    } finally {
      await close();
    }
  });
});
