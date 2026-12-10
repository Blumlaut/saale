import {
  test,
  expect,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from "@playwright/test";

import { gotoAndSettle, sessionContext } from "./utils";
import {
  SIDEBAR_NAV_ITEM_IDS,
  SIDEBAR_NAV_ITEMS,
  type SidebarNavItemId,
} from "@/lib/navigation/sidebar-nav";

/**
 * Navigation customization.
 *
 * Drives the real settings editor against the real API: reordering and hiding
 * must be visible in the top bar immediately *and* survive a reload, and the
 * layout must be shared by the desktop bar and the phone's drawer.
 *
 * The layout lives on the shared e2e user, so the file runs serially and resets
 * to the default before every test  otherwise one test's layout leaks into the
 * next one's assertions.
 */

const DESKTOP = { width: 1280, height: 900 };
const MOBILE = { width: 375, height: 667 };

/**
 * The default sidebar order.
 *
 * Opt-in items are registered but hidden until the user enables them, so they
 * are not part of the default order. `NAV_LABELS_ANY` is what a label filter
 * uses, so an opt-in item that wrongly shows cannot slip past these assertions.
 */
/** Items that start hidden: their switch is off after a reset. */
const OPT_IN_LABELS = new Set(
  SIDEBAR_NAV_ITEMS.filter((item) => item.defaultHidden === true).map((item) => item.label),
);

const NAV_LABELS = [
  "Chat",
  "Projects",
  "Mail",
  "Contacts",
  "Calendar",
  "Tasks",
  "Jobs",
  "Servers",
  "Settings",
];
const NAV_LABELS_ANY = [...NAV_LABELS, ...OPT_IN_LABELS];

test.describe.configure({ mode: "serial" });

/** The layout lives on the shared user, so every test starts from the default. */
async function resetLayout(request: APIRequestContext): Promise<void> {
  const res = await request.patch("/api/settings/sidebar-nav", { data: { items: null } });
  if (!res.ok()) console.warn(`e2e: sidebar layout reset failed (${res.status()})`);
}

test.beforeEach(async ({ request }) => {
  await resetLayout(request);
});

test.afterAll(async ({ request }) => {
  await resetLayout(request);
});

/** The bar's item labels, left to right. The drawer trigger is not an item. */
async function barOrder(page: Page): Promise<string[]> {
  return page.locator("nav[data-slot=top-bar] .no-scrollbar").evaluate((row, labels) => {
    return [...row.querySelectorAll("a, button")]
      .map((element) => (element.textContent ?? "").trim())
      .filter((text) => labels.includes(text));
  }, NAV_LABELS_ANY);
}

/** Row index in the editor, which lists the whole registry including hidden items. */
function rowIndex(id: SidebarNavItemId): number {
  const index = SIDEBAR_NAV_ITEMS.findIndex((item) => item.id === id);
  if (index === -1) throw new Error(`e2e: ${id} is not a sidebar item`);
  return index;
}

/** An item of the desktop bar: a link, or a menu button when it has pages. */
function barItem(page: Page, label: string) {
  const bar = page.locator("nav[data-slot=top-bar]");
  return bar
    .getByRole("link", { name: label, exact: true })
    .or(bar.getByRole("button", { name: label, exact: true }));
}

/** The phone drawer's area labels, left to right, in the order it lists them. */
async function drawerLabels(page: Page): Promise<string[]> {
  const areas = page.getByRole("navigation", { name: "Areas" });
  await areas.waitFor({ state: "visible", timeout: 10_000 });
  return areas
    .locator("a")
    .evaluateAll((links) => links.map((link) => (link.textContent ?? "").trim()));
}

/** The visible item ids as the server stores them  proves a save landed. */
async function persistedIds(ctx: BrowserContext): Promise<string[]> {
  const res = await ctx.request.get("/api/settings/sidebar-nav");
  const body = (await res.json()) as { items?: { id: string; hidden: boolean }[] };
  // A failed read leaves the poll nothing to compare, so say what went wrong.
  if (!body.items) throw new Error(`e2e: reading the sidebar layout failed (${res.status()})`);
  return body.items.filter((item) => !item.hidden).map((item) => item.id);
}

/** Open Settings → Appearance and wait for the sidebar editor. */
async function openAppearance(page: Page) {
  if (!page.url().endsWith("/dashboard/settings/appearance")) {
    await page.goto("/dashboard/settings/appearance", { waitUntil: "domcontentloaded" });
  }
  await expect(page.getByRole("heading", { name: "Navigation" })).toBeVisible();
}

test.describe("sidebar customization", () => {
  test("reorders an item with the arrow buttons and keeps it after a reload", async ({
    browser,
  }) => {
    const ctx = await sessionContext(browser, { viewport: DESKTOP });
    const page = await ctx.newPage();
    await page.goto("/dashboard/settings", { waitUntil: "domcontentloaded" });

    expect(await barOrder(page)).toEqual(NAV_LABELS);

    await openAppearance(page);
    // The layout also holds hidden items, so Settings needs as many clicks as
    // the registry has entries above it. Click until it reaches the top.
    const moveUp = page.getByRole("button", { name: "Move Settings up" });
    for (let i = 0; i < 20 && !(await moveUp.isDisabled()); i++) {
      await moveUp.click();
    }

    // Settings is first now  in the editor and in the bar itself.
    await expect(page.getByRole("button", { name: "Move Settings up" })).toBeDisabled();
    await expect
      .poll(() => persistedIds(ctx))
      .toEqual([
        "settings",
        "chat",
        "coder",
        "mail",
        "contacts",
        "calendar",
        "tasks",
        "jobs",
        "infra",
      ]);

    const reordered = [
      "Settings",
      "Chat",
      "Projects",
      "Mail",
      "Contacts",
      "Calendar",
      "Tasks",
      "Jobs",
      "Servers",
    ];
    await expect.poll(() => barOrder(page)).toEqual(reordered);

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect.poll(() => barOrder(page)).toEqual(reordered);

    await ctx.close();
  });

  test("reorders an item by dragging it", async ({ browser }) => {
    const ctx = await sessionContext(browser, { viewport: DESKTOP });
    const page = await ctx.newPage();
    await openAppearance(page);

    const rows = page.locator('div[draggable="true"]');
    await expect(rows).toHaveCount(SIDEBAR_NAV_ITEMS.length);
    // Drag Tasks onto Chat.
    await rows.nth(rowIndex("tasks")).dragTo(rows.nth(rowIndex("chat")));

    await expect(page.getByRole("button", { name: "Move Tasks up" })).toBeDisabled();
    await expect
      .poll(() => barOrder(page))
      .toEqual([
        "Tasks",
        "Chat",
        "Projects",
        "Mail",
        "Contacts",
        "Calendar",
        "Jobs",
        "Servers",
        "Settings",
      ]);

    await ctx.close();
  });

  test("hides an item from the desktop bar and the mobile bar", async ({ browser }) => {
    const ctx = await sessionContext(browser, { viewport: DESKTOP });
    const page = await ctx.newPage();
    await openAppearance(page);

    await page.getByRole("switch", { name: "Show Mail in the navigation" }).click();

    // Stored before the phone opens it  the desktop bar applies edits optimistically.
    await expect
      .poll(() => persistedIds(ctx))
      .toEqual(["chat", "coder", "contacts", "calendar", "tasks", "jobs", "infra", "settings"]);

    await expect
      .poll(() => barOrder(page))
      .toEqual([
        "Chat",
        "Projects",
        "Contacts",
        "Calendar",
        "Tasks",
        "Jobs",
        "Servers",
        "Settings",
      ]);
    await expect(barItem(page, "Mail")).toHaveCount(0);
    await ctx.close();

    // Same layout on a phone: the drawer drops the item and keeps the order.
    const mobile = await sessionContext(browser, { viewport: MOBILE });
    const mobilePage = await mobile.newPage();
    // Settled first: a click before hydration is swallowed and the drawer never opens.
    await gotoAndSettle(mobilePage, "/dashboard/chat");
    await mobilePage.getByRole("button", { name: "Open navigation" }).click();

    // Admins get the Admin item appended to the drawer  it's not part of the layout.
    const me = (await (await mobile.request.get("/api/auth/get-session")).json()) as {
      user?: { role?: string };
    };
    const expectedLabels = [
      "Chat",
      "Projects",
      "Contacts",
      "Calendar",
      "Tasks",
      "Jobs",
      "Servers",
      "Settings",
    ];
    if (me.user?.role === "admin") expectedLabels.push("Admin");

    // The drawer renders the default layout until the stored one arrives  poll.
    await expect.poll(() => drawerLabels(mobilePage), { timeout: 15_000 }).toEqual(expectedLabels);
    await mobile.close();
  });

  test("fits every item in the bar at 1280", async ({ browser }) => {
    const ctx = await sessionContext(browser, { viewport: { width: 1280, height: 900 } });
    // Every item visible is the widest the bar gets, and the width where labels
    // start showing: this is where a label can push an item out of reach.
    const res = await ctx.request.patch("/api/settings/sidebar-nav", {
      data: { items: SIDEBAR_NAV_ITEM_IDS.map((id) => ({ id, hidden: false })) },
    });
    expect(res.status()).toBe(200);

    const page = await ctx.newPage();
    try {
      await gotoAndSettle(page, "/dashboard/chat");
      // The bar renders the default layout until the stored one arrives.
      await expect
        .poll(() => page.locator("nav[data-slot=top-bar]").innerText())
        .toContain("Projects");

      const bar = await page.locator("nav[data-slot=top-bar]").evaluate((nav) => {
        const items = nav.querySelector<HTMLElement>(".no-scrollbar");
        if (!items) throw new Error("the bar has no item row");
        const last = items.lastElementChild as HTMLElement | null;
        return {
          overflow: items.scrollWidth - items.clientWidth,
          lastLabel: (last?.textContent ?? "").trim(),
          lastRight: last?.getBoundingClientRect().right ?? 0,
          barRight: nav.getBoundingClientRect().right,
        };
      });

      expect(bar.overflow, "the items scroll out of the bar").toBeLessThanOrEqual(1);
      expect(bar.lastLabel).toBe("Settings");
      expect(bar.lastRight).toBeLessThanOrEqual(bar.barRight);
    } finally {
      await ctx.close();
    }
  });

  test("marks the items that open a menu", async ({ browser }) => {
    const ctx = await sessionContext(browser, { viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    try {
      await gotoAndSettle(page, "/dashboard/chat");
      const menus = page.locator('nav[data-slot=top-bar] [data-nav-id][aria-haspopup="menu"]');
      const chevron = "[data-slot=nav-menu-chevron]";
      // Jobs and Settings always have pages of their own.
      await expect(menus.first()).toBeVisible();
      for (const item of await menus.all()) await expect(item.locator(chevron)).toBeVisible();

      // A plain link goes straight to its page, so a chevron there would lie.
      const links = page.locator("nav[data-slot=top-bar] a[data-nav-id]");
      for (const link of await links.all()) await expect(link.locator(chevron)).toHaveCount(0);

      const first = menus.first();
      const mark = first.locator(chevron);
      await expect(mark).toHaveCSS("rotate", "none");
      await first.click();
      // The chevron turns over while the menu is open, and back when it closes.
      await expect(mark).toHaveCSS("rotate", "180deg");
      await page.keyboard.press("Escape");
      await expect(mark).toHaveCSS("rotate", "none");
    } finally {
      await ctx.close();
    }
  });

  test("moves the active mark to the item you open", async ({ browser }) => {
    const ctx = await sessionContext(browser, { viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    try {
      await gotoAndSettle(page, "/dashboard/chat");

      const mark = page.locator("nav[data-slot=top-bar] [data-slot=nav-mark]");
      await expect(mark).toBeVisible();
      const atChat = await mark.evaluate((el) => el.getBoundingClientRect().left);

      await page.getByRole("link", { name: "Contacts", exact: true }).click();
      await expect(page).toHaveURL(/\/dashboard\/contacts$/);
      // The one mark slides to the new item instead of each item drawing its own.
      await expect
        .poll(() => mark.evaluate((el) => el.getBoundingClientRect().left))
        .toBeGreaterThan(atChat + 20);
    } finally {
      await ctx.close();
    }
  });

  test("keeps the mark visible on the item it marks", async ({ browser }) => {
    const ctx = await sessionContext(browser, { viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    try {
      await gotoAndSettle(page, "/dashboard/chat");
      await page.getByRole("link", { name: "Contacts", exact: true }).click();
      await expect(page).toHaveURL(/\/dashboard\/contacts$/);

      await expect
        .poll(() =>
          page.evaluate(() => {
            const mark = document.querySelector<HTMLElement>('[data-slot="nav-mark"]');
            const active = document.querySelector<HTMLElement>(
              'nav[data-slot="top-bar"] [aria-current="page"]',
            );
            if (!mark || !active) return "no mark or no active item";

            // The active item's accent fill comes later in the tree, so a mark
            // without its own layer is painted under it and reads as missing.
            // Hit testing follows the same order as painting.
            mark.style.pointerEvents = "auto";
            const box = mark.getBoundingClientRect();
            const hit = document.elementFromPoint(
              box.left + box.width / 2,
              box.top + box.height / 2,
            );
            mark.style.pointerEvents = "";

            const item = active.getBoundingClientRect();
            if (hit !== mark) return `the mark is under ${hit?.tagName ?? "nothing"}`;
            if (box.left < item.left - 1 || box.right > item.right + 1)
              return "the mark is not inside its item";
            return "visible";
          }),
        )
        .toBe("visible");
    } finally {
      await ctx.close();
    }
  });

  test("reflects a layout saved elsewhere and restores the default on reset", async ({
    browser,
  }) => {
    const ctx = await sessionContext(browser, { viewport: DESKTOP });
    const page = await ctx.newPage();

    const res = await ctx.request.patch("/api/settings/sidebar-nav", {
      data: {
        items: [
          { id: "tasks", hidden: true },
          { id: "chat", hidden: false },
        ],
      },
    });
    expect(res.status()).toBe(200);
    const { items } = (await res.json()) as { items: { id: string; hidden: boolean }[] };
    // Items the layout doesn't mention keep showing, appended after the ordered ones.
    expect(items).toHaveLength(SIDEBAR_NAV_ITEMS.length);
    expect(items.find((item) => item.id === "tasks")?.hidden).toBe(true);
    expect(items.find((item) => item.id === "calendar")?.hidden).toBe(false);

    await openAppearance(page);
    await expect(
      page.getByRole("switch", { name: "Show Tasks in the navigation" }),
    ).not.toBeChecked();
    await expect(barItem(page, "Tasks")).toHaveCount(0);

    await page.getByRole("button", { name: "Reset" }).click();

    // Only the editor's rows: the appearance page has switches of its own.
    const switches = page.locator('div[draggable="true"]').getByRole("switch");
    await expect(switches).toHaveCount(SIDEBAR_NAV_ITEMS.length);
    for (const item of await switches.all()) {
      // The opt-in items start hidden, so only the everyday ones are on.
      const optIn = (await item.getAttribute("aria-label"))?.match(
        /^Show (\w+) in the navigation$/,
      );
      if (optIn?.[1] && OPT_IN_LABELS.has(optIn[1])) continue;
      await expect(item).toBeChecked();
    }
    await expect(page.getByRole("button", { name: "Reset" })).toBeDisabled();
    await expect.poll(() => barOrder(page)).toEqual(NAV_LABELS);

    await ctx.close();
  });

  test("keeps the last visible item from being hidden", async ({ browser }) => {
    const ctx = await sessionContext(browser, { viewport: DESKTOP });
    const page = await ctx.newPage();

    const res = await ctx.request.patch("/api/settings/sidebar-nav", {
      // Everything hidden but Chat, whatever the registry holds today.
      data: { items: SIDEBAR_NAV_ITEM_IDS.map((id) => ({ id, hidden: id !== "chat" })) },
    });
    expect(res.status()).toBe(200);

    await openAppearance(page);
    const chatSwitch = page.getByRole("switch", { name: "Show Chat in the navigation" });
    await expect(chatSwitch).toBeDisabled();
    await expect(page.getByRole("switch", { name: "Show Mail in the navigation" })).toBeEnabled();
    // Settings itself can never be hidden  it's the only place the layout is edited.
    await expect(
      page.getByRole("switch", { name: "Show Settings in the navigation" }),
    ).toBeDisabled();

    // The server coerces hidden pinned items back to visible, too.
    const coerced = await ctx.request.patch("/api/settings/sidebar-nav", {
      data: { items: [{ id: "chat", hidden: true }] },
    });
    expect(coerced.status()).toBe(200);
    const { items: coercedItems } = (await coerced.json()) as {
      items: { id: string; hidden: boolean }[];
    };
    expect(coercedItems.find((item) => item.id === "settings")?.hidden).toBe(false);
    expect(coercedItems.find((item) => item.id === "chat")?.hidden).toBe(true);
    await expect(chatSwitch).toBeDisabled();

    await ctx.close();
  });

  test("fits the editor on a 320px screen", async ({ browser }) => {
    const phone = await sessionContext(browser, { viewport: { width: 320, height: 667 } });
    const phonePage = await phone.newPage();
    await openAppearance(phonePage);

    // No horizontal overflow, and every row stays reachable by scrolling.
    const overflow = await phonePage.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(2);

    const lastRow = phonePage.getByRole("switch", { name: "Show Settings in the navigation" });
    await lastRow.scrollIntoViewIfNeeded();
    await expect(lastRow).toBeVisible();
    await expect(phonePage.getByRole("button", { name: "Move Settings up" })).toBeInViewport();

    await phone.close();
  });
});
