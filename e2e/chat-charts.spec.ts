import fs from "node:fs/promises";
import path from "node:path";

import { expect, test, type APIRequestContext, type Browser, type Page } from "@playwright/test";

import { createChatSession, discardChatSessions, gotoAndSettle, sessionContext } from "./utils";

/**
 * A chart and a diagram are the one part of a message the browser draws for
 * itself, out of a library loaded on demand. What has to hold in a real
 * browser: the fence turns into a drawing, the drawing fits the bubble, and a
 * change of mode repaints it.
 *
 * Mocked messages: what is under test is the drawing, not a model.
 */

const SHOTS = path.resolve(".dev/shots");

const STACKED_BAR = `{
  "title": "Revenue by region",
  "data": { "values": [
    { "month": "Jan", "region": "EU", "revenue": 120 },
    { "month": "Jan", "region": "US", "revenue": 90 },
    { "month": "Feb", "region": "EU", "revenue": 140 },
    { "month": "Feb", "region": "US", "revenue": 110 },
    { "month": "Mar", "region": "EU", "revenue": 165 },
    { "month": "Mar", "region": "US", "revenue": 125 }
  ] },
  "mark": "bar",
  "encoding": {
    "x": { "field": "month", "type": "nominal", "axis": { "labelAngle": 0 } },
    "y": { "field": "revenue", "type": "quantitative" },
    "color": { "field": "region", "type": "nominal" }
  }
}`;

const LINE = `{
  "title": "Weekly active users",
  "data": { "values": [
    { "date": "2026-01-05", "users": 120 },
    { "date": "2026-01-12", "users": 180 },
    { "date": "2026-01-19", "users": 240 },
    { "date": "2026-01-26", "users": 310 }
  ] },
  "mark": { "type": "line", "point": true },
  "encoding": {
    "x": { "field": "date", "type": "temporal" },
    "y": { "field": "users", "type": "quantitative" }
  }
}`;

const DONUT = `{
  "title": "Where the week went",
  "data": { "values": [
    { "kind": "Chat", "hours": 12 },
    { "kind": "Mail", "hours": 6 },
    { "kind": "Coding", "hours": 20 }
  ] },
  "mark": { "type": "arc", "innerRadius": 60 },
  "encoding": {
    "theta": { "field": "hours", "type": "quantitative" },
    "color": { "field": "kind", "type": "nominal" }
  }
}`;

const FLOWCHART = `flowchart LR
  A[Inbox] --> B{Triage}
  B -->|urgent| C[Reply now]
  B -->|later| D[Queue]
  D --> E[Digest]`;

/** The axis format `.0f%` is not a d3-format specifier, so Vega draws an empty svg. */
const BAD_PERCENT_FORMAT = `{
  "data": { "values": [
    { "host": "pihole", "pct": 9.6 },
    { "host": "proxmox", "pct": 7.6 }
  ] },
  "mark": "bar",
  "encoding": {
    "y": { "field": "host", "type": "nominal" },
    "x": { "field": "pct", "type": "quantitative", "axis": { "format": ".0f%" } }
  }
}`;

/** The encoding asks for a field the rows spell differently. */
const MISNAMED_FIELD = `{
  "data": { "values": [
    { "ticker": "AAPL", "w": 7.73 },
    { "ticker": "NVDA", "w": 5.41 }
  ] },
  "mark": "bar",
  "encoding": {
    "y": { "field": "ticker", "type": "nominal" },
    "x": { "field": "weight", "type": "quantitative" }
  }
}`;

const OPENING =
  "Here is the quarter at a glance. Revenue climbs every month, and the EU is the larger half.";

const ANSWER = [
  OPENING,
  "",
  "```vega-lite",
  STACKED_BAR,
  "```",
  "",
  "Users grew fastest in the last two weeks of January, which is when the digest went out.",
  "",
  "```vega-lite",
  LINE,
  "```",
  "",
  "```vega-lite",
  DONUT,
  "```",
  "",
  "The triage flow that produced those numbers:",
  "",
  "```mermaid",
  FLOWCHART,
  "```",
  "",
  "| Team | Tickets | Open |",
  "| ---- | ------- | ---- |",
  "| Platform | 42 | 7 |",
  "| Billing | 27 | 3 |",
  "",
  "```ts",
  "const tickets = await loadTickets({ team: 'platform' });",
  "```",
].join("\n");

interface Fence {
  language: "vega-lite" | "mermaid";
  source: string;
}

/** Every fenced block the shipped skill's references carry. */
async function skillFences(): Promise<Fence[]> {
  const files = ["vega-lite.md", "mermaid.md"].map((name) =>
    path.resolve("skills/visuals/references", name),
  );
  const fences: Fence[] = [];
  for (const file of files) {
    const text = await fs.readFile(file, "utf8");
    for (const match of text.matchAll(/^```(vega-lite|mermaid)\n([\s\S]*?)^```$/gm)) {
      fences.push({ language: match[1] as Fence["language"], source: match[2] ?? "" });
    }
  }
  return fences;
}

/** The fences as one message, so a template that draws nowhere fails here. */
async function templateMessage(): Promise<{ content: string; fences: Fence[] }> {
  const fences = await skillFences();
  const blocks = fences.map(
    (fence) => `\`\`\`${fence.language}\n${fence.source.trimEnd()}\n\`\`\``,
  );
  return { content: ["Every template below.", "", ...blocks].join("\n\n"), fences };
}

let sessionId = "";

test.beforeAll(async ({ request }: { request: APIRequestContext }) => {
  sessionId = await createChatSession(request, "charts");
});

test.afterAll(async ({ request }: { request: APIRequestContext }) => {
  await discardChatSessions(request, [sessionId]);
});

interface OpenOptions {
  width: number;
  height: number;
  dark?: boolean;
  content?: string;
  /** Text the message opens with, so the test knows the transcript has it. */
  opening?: string;
}

async function openChat(
  browser: Browser,
  options: OpenOptions,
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
      content: "How did the quarter go?",
      thinking: undefined,
      toolCalls: undefined,
      parentMessageId: undefined,
      createdAt: new Date(Date.UTC(2026, 0, 1, 12)).toISOString(),
      attachments: undefined,
    },
    {
      id: "a1",
      role: "assistant",
      content: options.content ?? ANSWER,
      thinking: undefined,
      toolCalls: undefined,
      parentMessageId: undefined,
      createdAt: new Date(Date.UTC(2026, 0, 1, 12, 1)).toISOString(),
      attachments: undefined,
    },
  ];
  await page.route(/\/api\/chat\/sessions\/[^/]+\/messages$/, (route) =>
    route.fulfill({ json: { messages, queuedMessages: [], session: { title: "charts" } } }),
  );
  await gotoAndSettle(page, `/dashboard/chat/${sessionId}`);

  const bubble = page.locator("[data-quoteable]").last();
  await expect(bubble).toContainText(options.opening ?? OPENING, { timeout: 20_000 });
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

/** Waits until every fence of a language has drawn, then returns the bubble. */
async function drawn(
  page: Page,
  counts: { "vega-lite": number; mermaid: number },
): Promise<ReturnType<Page["locator"]>> {
  const bubble = page.locator("[data-quoteable]").last();
  // Both libraries load on demand, so the drawing lands after the text.
  for (const [language, count] of Object.entries(counts)) {
    await expect(bubble.locator(`[data-rich-block="${language}"] svg`)).toHaveCount(count, {
      timeout: 45_000,
    });
  }
  return bubble;
}

test.describe("charts and diagrams in a message", () => {
  for (const mode of ["light", "dark"] as const) {
    test(`draws every fence in place in ${mode} mode`, async ({ browser }) => {
      // Tall enough that the whole answer is one picture: the transcript is its
      // own scroller, so a viewport shot of a scrolling bubble cuts it up.
      const { page, close } = await openChat(browser, {
        width: 1440,
        height: 2400,
        dark: mode === "dark",
      });
      try {
        const bubble = await drawn(page, { "vega-lite": 3, mermaid: 1 });
        // Only once everything has drawn: a shot of the text alone says nothing.
        await page.screenshot({ path: path.join(SHOTS, `charts-${mode}.png`) });

        // Nothing fell back to the code block a fence would otherwise be.
        await expect(bubble.locator("pre code")).toHaveCount(1);
        await expect(bubble.locator("pre code.language-vega-lite")).toHaveCount(0);
        await expect(bubble.locator("pre code.language-mermaid")).toHaveCount(0);

        expect(await overflow(page)).toBeLessThanOrEqual(1);
      } finally {
        await close();
      }
    });
  }

  test("shows the source when an encoding names a field the rows do not have", async ({
    browser,
  }) => {
    // Vega would draw this, with an empty plot and a zero axis, which reads as
    // a broken chart rather than a spec that misses a name.
    const { page, close } = await openChat(browser, {
      width: 1440,
      height: 900,
      content: ["Weights by ticker.", "", "```vega-lite", MISNAMED_FIELD, "```"].join("\n"),
      opening: "Weights by ticker.",
    });
    try {
      const bubble = page.locator("[data-quoteable]").last();
      await expect(bubble.locator("pre")).toHaveCount(1);
      await expect(bubble.locator("pre")).toContainText('"weight"');
      await expect(bubble.locator('[data-rich-block="vega-lite"]')).toHaveCount(0);
      await page.screenshot({ path: path.join(SHOTS, "chart-bad-field.png") });
    } finally {
      await close();
    }
  });

  test("shows the source when an axis format is not a d3-format specifier", async ({ browser }) => {
    const { page, close } = await openChat(browser, {
      width: 1440,
      height: 900,
      content: ["CPU by host.", "", "```vega-lite", BAD_PERCENT_FORMAT, "```"].join("\n"),
      opening: "CPU by host.",
    });
    try {
      const bubble = page.locator("[data-quoteable]").last();
      await expect(bubble.locator("pre")).toHaveCount(1);
      await expect(bubble.locator("pre")).toContainText(".0f%");
      await expect(bubble.locator('[data-rich-block="vega-lite"]')).toHaveCount(0);
    } finally {
      await close();
    }
  });

  test("fits a phone", async ({ browser }) => {
    const { page, close } = await openChat(browser, { width: 375, height: 800 });
    try {
      await drawn(page, { "vega-lite": 3, mermaid: 1 });

      expect(await overflow(page)).toBeLessThanOrEqual(1);
      // The chart is as wide as the bubble it sits in, not the window.
      const widths = await page.evaluate(() => {
        const block = document.querySelector<HTMLElement>('[data-rich-block="vega-lite"]');
        const svg = block?.querySelector("svg");
        if (!block || !svg) throw new Error("the first chart is not drawn");
        return { block: block.clientWidth, svg: svg.getBoundingClientRect().width };
      });
      expect(widths.svg).toBeLessThanOrEqual(widths.block + 1);
      expect(widths.block).toBeLessThan(375);
    } finally {
      await close();
    }
  });

  test("draws every template the skill ships", async ({ browser }) => {
    const { content, fences } = await templateMessage();
    const counts = {
      "vega-lite": fences.filter((fence) => fence.language === "vega-lite").length,
      mermaid: fences.filter((fence) => fence.language === "mermaid").length,
    };
    expect(counts["vega-lite"]).toBeGreaterThan(5);
    expect(counts.mermaid).toBeGreaterThan(4);

    // One per template, so a reader copying one gets a picture rather than
    // source. Wide and tall: nothing here is about layout.
    const { page, close } = await openChat(browser, {
      width: 1440,
      height: 2400,
      content,
      opening: "Every template below.",
    });
    try {
      const bubble = await drawn(page, counts);
      await expect(bubble.locator("pre code")).toHaveCount(0);
      expect(await overflow(page)).toBeLessThanOrEqual(1);
    } finally {
      await close();
    }
  });

  test("repaints a chart when the mode changes", async ({ browser }) => {
    const { page, close } = await openChat(browser, { width: 1440, height: 900 });
    try {
      await drawn(page, { "vega-lite": 3, mermaid: 1 });
      const label = page.locator('[data-rich-block="vega-lite"] svg text').first();
      const before = await label.getAttribute("fill");
      expect(before).toBeTruthy();

      await page.emulateMedia({ colorScheme: "dark" });

      // The chart reads its colours off the page, so a new palette has to reach
      // an svg that is already drawn.
      await expect.poll(() => label.getAttribute("fill"), { timeout: 15_000 }).not.toBe(before);
    } finally {
      await close();
    }
  });
});
