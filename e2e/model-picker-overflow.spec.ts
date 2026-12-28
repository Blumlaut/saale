import { test, expect } from "@playwright/test";

import {
  createChatSession,
  discardChatSessions,
  gotoAndSettle,
  sessionContext,
  settle,
} from "./utils";

/**
 * Model picker overflow guardrail.
 *
 * The model list is capped (`ScrollArea max-h-[340px]`) and must scroll *inside*
 * the popover. If the ScrollArea regresses (e.g. its viewport stops being
 * clamped), a long model list overflows past the popover's bottom edge and the
 * last options render outside the dropdown bounds.
 *
 * The models endpoint is mocked so the picker renders a list tall enough to
 * exceed the cap, without needing a provider configured for the e2e user.
 */

const MODEL_COUNT = 15;
/** The cap on the list's ScrollArea in `model-picker.tsx`. */
const MAX_LIST_PX = 340;

function mockModelsResponse() {
  const models = {
    custom: Array.from({ length: MODEL_COUNT }, (_, i) => ({
      id: `e2e-model-${i}`,
      name: `E2E Model ${i}`,
      reasoning: false,
      vision: false,
    })),
  };
  return {
    providers: [
      { id: "custom", name: "Custom", modelCount: MODEL_COUNT, modelsConfigurable: true },
    ],
    models,
    totalModels: MODEL_COUNT,
    disabledModels: [],
  };
}

test.describe("Model picker overflow", () => {
  test("long model list scrolls inside the popover, never past its bounds", async ({ browser }) => {
    const ctx = await sessionContext(browser, { viewport: { width: 375, height: 667 } });
    const page = await ctx.newPage();

    // Intercept the models fetch so the picker renders an overflowing list
    // regardless of the e2e user's configured providers.
    await page.route("**/api/providers/models*", (route) =>
      route.fulfill({ json: mockModelsResponse() }),
    );

    // The header's model picker only renders for an active session.
    const sessionId = await createChatSession(page.request, "E2E model picker overflow");

    try {
      await gotoAndSettle(page, `/dashboard/chat/${sessionId}`);

      // The trigger sits in the header and is the only visible one: a narrow
      // header keeps its icon and drops the model's name.
      const trigger = page.locator('[aria-label^="Model:"]:visible').first();
      await trigger.waitFor({ state: "visible", timeout: 15_000 });
      await trigger.click();

      const popover = page.locator('[data-slot="popover-content"]').first();
      await popover.locator('input[placeholder="Search models..."]').waitFor({ state: "visible" });
      await settle(page);

      const viewport = popover.locator('[data-slot="scroll-area-viewport"]');
      const optionCount = await viewport.locator("button").count();
      // The Default row leads the list, then one row per model.
      expect(optionCount).toBe(MODEL_COUNT + 1);

      const popBox = (await popover.boundingBox())!;
      const vpBox = (await viewport.boundingBox())!;
      const { clientHeight, scrollHeight } = await viewport.evaluate((el) => ({
        clientHeight: el.clientHeight,
        scrollHeight: el.scrollHeight,
      }));

      // The list is tall enough that it *would* overflow the cap…
      expect(scrollHeight).toBeGreaterThan(MAX_LIST_PX);
      // …so the viewport must be clamped and scroll internally.
      expect(clientHeight).toBeLessThanOrEqual(MAX_LIST_PX);
      expect(scrollHeight).toBeGreaterThan(clientHeight);

      // The viewport stays inside the popover, and the popover stays in the window.
      expect(vpBox.y).toBeGreaterThanOrEqual(popBox.y - 1);
      expect(vpBox.y + vpBox.height).toBeLessThanOrEqual(popBox.y + popBox.height + 1);
      expect(popBox.y).toBeGreaterThanOrEqual(0);
      expect(popBox.y + popBox.height).toBeLessThanOrEqual(667);
      expect(popBox.x).toBeGreaterThanOrEqual(0);
      expect(popBox.x + popBox.width).toBeLessThanOrEqual(375);

      // The last option must be reachable by scrolling and remain inside the
      // viewport  not rendered past the popover's bottom edge.
      await viewport.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await settle(page);
      const lastOption = viewport.locator("button").last();
      const lastBox = (await lastOption.boundingBox())!;
      expect(lastBox.y).toBeGreaterThanOrEqual(vpBox.y - 1);
      expect(lastBox.y + lastBox.height).toBeLessThanOrEqual(vpBox.y + vpBox.height + 1);
    } finally {
      await discardChatSessions(page.request, [sessionId]);
      await ctx.close();
    }
  });
});
