import { test, expect } from "@playwright/test";

import { gotoAndSettle, sessionContext } from "./utils";

test.describe("laser strobe easter egg", () => {
  test("covers the screen with AWAWA, then returns to the page", async ({ browser }) => {
    const ctx = await sessionContext(browser, { viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    try {
      await gotoAndSettle(page, "/dashboard/chat");
      await page.getByRole("button", { name: "Laser strobe" }).click();

      const strobe = page.locator('[data-slot="laser-strobe"]');
      await expect(strobe).toBeVisible();
      await expect(strobe.getByText("AWAWA")).toBeVisible();
      await expect(strobe.locator(".laser-beam")).toHaveCount(8);
      const box = await strobe.boundingBox();
      expect(box).toMatchObject({ x: 0, y: 0, width: 1280, height: 800 });

      await expect(strobe).toBeHidden({ timeout: 5_000 });
    } finally {
      await ctx.close();
    }
  });

  test("keeps the word still and the beams out with reduced motion", async ({ browser }) => {
    const ctx = await sessionContext(browser, {
      viewport: { width: 1280, height: 800 },
      reducedMotion: "reduce",
    });
    const page = await ctx.newPage();
    try {
      await gotoAndSettle(page, "/dashboard/chat");
      await page.getByRole("button", { name: "Laser strobe" }).click();

      const strobe = page.locator('[data-slot="laser-strobe"]');
      await expect(strobe.getByText("AWAWA")).toBeVisible();
      await expect(strobe.locator(".laser-beam")).toHaveCount(0);
      await expect(strobe).toBeHidden({ timeout: 5_000 });
    } finally {
      await ctx.close();
    }
  });
});
