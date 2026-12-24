import { test, expect, webkit, type Page } from "@playwright/test";

import { createChatSession, discardChatSessions, gotoAndSettle, sessionContext } from "./utils";

/**
 * Loading spinners must rotate about their own centre.
 *
 * A spinner whose box moves, resizes or goes non-square while it spins is
 * wobbling. `animate-spin` is a `transform: rotate()` animation, so a box
 * that is squeezed by a flex parent, or anchored by a transform the
 * animation overrides, shows up here as centre drift or a non-square box.
 *
 * The sweep samples every `.animate-spin` element a route shows while it
 * loads. Busy states that need a real action to reach (saving, syncing)
 * are covered by the autodiscovery test below, which holds one spinner
 * on screen with a mocked, delayed response.
 */

interface SpinnerSample {
  path: string;
  samples: number;
  maxCenterDrift: number;
  maxAspectError: number;
  width: number;
  height: number;
  transformOrigin: string;
}

async function measureVisibleSpinner(
  page: Page,
  path: string,
  selector = ".animate-spin",
): Promise<SpinnerSample | null> {
  return page.evaluate(
    async ({ path, selector }) => {
      const el = [...document.querySelectorAll<HTMLElement>(selector)].find(
        (node) => node.getBoundingClientRect().width > 0,
      );
      if (!el) return null;
      const rects: { x: number; y: number; w: number; h: number }[] = [];
      await new Promise<void>((resolve) => {
        const started = performance.now();
        const tick = () => {
          // A load spinner that unmounts was replaced, not wobbled: stop there.
          if (!el.isConnected) return resolve();
          const r = el.getBoundingClientRect();
          if (r.width === 0) return resolve();
          rects.push({ x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height });
          if (performance.now() - started < 1200) requestAnimationFrame(tick);
          else resolve();
        };
        requestAnimationFrame(tick);
      });
      const median = (values: number[]) =>
        [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
      const cx = median(rects.map((r) => r.x));
      const cy = median(rects.map((r) => r.y));
      const first = rects[0] ?? { w: 0, h: 0 };
      return {
        path,
        samples: rects.length,
        maxCenterDrift: Math.max(...rects.map((r) => Math.hypot(r.x - cx, r.y - cy))),
        maxAspectError: Math.max(...rects.map((r) => Math.abs(r.w - r.h))),
        width: first.w,
        height: first.h,
        transformOrigin: getComputedStyle(el).transformOrigin,
      };
    },
    { path, selector },
  );
}

async function waitForSpinner(page: Page, timeout = 1500): Promise<boolean> {
  try {
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll<HTMLElement>(".animate-spin")].some(
          (node) => node.getBoundingClientRect().width > 0,
        ),
      undefined,
      { timeout },
    );
    return true;
  } catch {
    return false;
  }
}

// The dashboard and admin routes from mobile-overflow.spec.ts.
const PAGES = [
  "/dashboard/chat",
  "/dashboard/coder",
  "/dashboard/files",
  "/dashboard/mail",
  "/dashboard/contacts",
  "/dashboard/calendar",
  "/dashboard/tasks",
  "/dashboard/jobs",
  "/dashboard/jobs/automations",
  "/dashboard/infra",
  "/dashboard/settings",
  "/dashboard/settings/appearance",
  "/dashboard/settings/calendar",
  "/dashboard/settings/chats",
  "/dashboard/settings/email",
  "/dashboard/settings/integrations",
  "/dashboard/settings/memories",
  "/dashboard/settings/models",
  "/dashboard/settings/notifications",
  "/dashboard/settings/personality",
  "/dashboard/settings/profile",
  "/dashboard/settings/prompts",
  "/dashboard/settings/security",
  "/dashboard/settings/tools",
  "/admin/models/providers",
  "/admin/models/availability",
  "/admin/plugins/logs",
  "/admin/users/accounts",
  "/admin/users/workspaces",
  "/admin/users/usage",
  "/admin/roles",
  "/admin/plugins",
  "/admin/settings/chats",
  "/admin/settings/signups",
  "/admin/settings/sso",
  "/admin/settings/mail",
  "/admin/settings/features",
  "/admin/settings/shared-mcp",
  "/admin/settings/shared-prompts",
  "/admin/settings/coder",
  "/admin/settings/branding",
  "/admin/settings/telegram",
  "/admin/settings/search",
  "/admin/settings/voice",
];

test("load spinners rotate about their centre on every route", async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  const ctx = await sessionContext(browser);
  const page = await ctx.newPage();
  try {
    // Hold load states open long enough to watch a full spin.
    await page.route("**/api/**", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 900));
      await route.continue();
    });
    const measured: SpinnerSample[] = [];
    for (const path of PAGES) {
      await page.goto(path, { waitUntil: "domcontentloaded" });
      if (await waitForSpinner(page)) {
        const sample = await measureVisibleSpinner(page, path);
        if (sample) measured.push(sample);
      }
    }
    await testInfo.attach("spinner-samples.json", {
      body: JSON.stringify(measured, null, 2),
      contentType: "application/json",
    });
    // A sweep that measured nothing would pass vacuously.
    expect(measured.length, "routes with a measurable load spinner").toBeGreaterThanOrEqual(5);
    for (const sample of measured) {
      expect(sample.maxCenterDrift, `${sample.path} centre drift`).toBeLessThanOrEqual(1);
      expect(sample.maxAspectError, `${sample.path} aspect error`).toBeLessThanOrEqual(1);
    }
  } finally {
    await ctx.close();
  }
});

test("autodiscovery spinner stays centred on the email input", async ({ browser }, testInfo) => {
  test.setTimeout(120_000);
  const ctx = await sessionContext(browser);
  const page = await ctx.newPage();
  let release!: () => void;
  try {
    // Hold the spinner on screen: discovery only finishes when told to.
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/email/autodiscover", async (route) => {
      await gate;
      await route.fulfill({ json: { failed: true } });
    });
    await gotoAndSettle(page, "/dashboard/settings/email");
    await page.getByRole("button", { name: "Add Account" }).click();
    const input = page.locator("#account-email");
    await expect(input).toBeVisible();
    await input.fill("someone@example.test");
    const spinner = page.locator("svg.animate-spin").filter({ visible: true }).first();
    await expect(spinner).toBeVisible({ timeout: 10_000 });

    const offsets = await page.evaluate(async () => {
      const input = document.querySelector<HTMLInputElement>("#account-email")!;
      const spinner = input.parentElement!.querySelector<HTMLElement>("svg.animate-spin")!;
      const values: number[] = [];
      await new Promise<void>((resolve) => {
        const started = performance.now();
        const tick = () => {
          const i = input.getBoundingClientRect();
          const s = spinner.getBoundingClientRect();
          values.push(Math.abs(i.top + i.height / 2 - (s.top + s.height / 2)));
          if (performance.now() - started < 1200) requestAnimationFrame(tick);
          else resolve();
        };
        requestAnimationFrame(tick);
      });
      return values;
    });
    await testInfo.attach("autodiscover-offsets.json", {
      body: JSON.stringify(offsets, null, 2),
      contentType: "application/json",
    });
    release();
    expect(Math.max(...offsets), "spinner centre vs input centre").toBeLessThanOrEqual(1);
  } finally {
    release();
    await ctx.close();
  }
});

test("a running tool call's spinner rotates about its centre", async ({ browser, request }) => {
  const sessionId = await createChatSession(request, "spinner stability");
  const ctx = await sessionContext(browser, { viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  try {
    await page.route(/\/api\/chat\/sessions\/[^/]+\/messages$/, (route) =>
      route.fulfill({
        json: { messages: [], queuedMessages: [], session: { title: "spinner stability" } },
      }),
    );
    // A turn that starts a bash call and never ends it, so the badge keeps
    // spinning while it is measured.
    let served = false;
    await page.route(/\/api\/chat\/sessions\/[^/]+\/stream/, (route) => {
      if (served) return route.fulfill({ status: 200, contentType: "text/event-stream", body: "" });
      served = true;
      const frame = (id: number, event: string, data: unknown) =>
        `id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
      return route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body:
          frame(1, "turn_start", { turnId: "spinner-turn", startedAt: new Date().toISOString() }) +
          frame(2, "tool_start", {
            turnId: "spinner-turn",
            toolCallId: "call-1",
            toolName: "bash",
            args: { command: "echo hi" },
          }),
      });
    });
    await gotoAndSettle(page, `/dashboard/chat/${sessionId}`);
    await expect(page.locator("svg.animate-spin").filter({ visible: true }).first()).toBeVisible({
      timeout: 10_000,
    });
    const sample = await measureVisibleSpinner(
      page,
      "/dashboard/chat (tool badge)",
      "svg.animate-spin",
    );
    expect(sample, "tool badge spinner present").not.toBeNull();
    expect(sample!.samples).toBeGreaterThanOrEqual(20);
    expect(sample!.maxCenterDrift).toBeLessThanOrEqual(1);
    expect(sample!.maxAspectError).toBeLessThanOrEqual(1);
  } finally {
    await ctx.close();
    await discardChatSessions(request, [sessionId]);
  }
});

// The reported wobble is mobile only, so the same measurements run in
// WebKit at a phone viewport: transform-origin on an SVG is engine
// specific, and a Chromium pass says nothing about Safari.
test("spinners stay centred in WebKit at a phone viewport", async () => {
  const browser = await webkit.launch();
  const ctx = await sessionContext(browser, {
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    hasTouch: true,
    isMobile: true,
  });
  const page = await ctx.newPage();
  try {
    await page.route("**/api/**", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 4000));
      await route.continue();
    });
    await page.goto("/dashboard/calendar", { waitUntil: "domcontentloaded" });
    expect(await waitForSpinner(page, 8000)).toBe(true);
    const sample = await measureVisibleSpinner(page, "/dashboard/calendar (webkit)");
    expect(sample, "load spinner present").not.toBeNull();
    expect(sample!.samples).toBeGreaterThanOrEqual(10);
    expect(sample!.maxCenterDrift).toBeLessThanOrEqual(1);
    expect(sample!.maxAspectError).toBeLessThanOrEqual(1);
  } finally {
    await ctx.close();
    await browser.close();
  }
});
