import { test, expect } from "@playwright/test";

import { discardChatSessions, gotoAndSettle, sessionContext } from "./utils";

/**
 * The Agents tab in a regular chat, and the side chat it opens.
 *
 * Creation goes through the real API: the point of the spec is that a chat
 * with the subagent switch on offers a side chat, and one opened from the
 * panel shows inline instead of taking the main chat off screen. No model
 * runs: the side chat is opened empty.
 */
test.describe("side chats", () => {
  test("opens a side chat inline from the Agents tab", async ({ browser }) => {
    const ctx = await sessionContext(browser, { viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    const created: string[] = [];
    try {
      const response = await page.request.post("/api/chat/sessions", {
        data: { title: "Side chat e2e", toolConfig: { subagent: true } },
      });
      expect(response.ok()).toBeTruthy();
      const body = (await response.json()) as { session?: { id?: string } };
      expect(body.session?.id).toBeTruthy();
      const sessionId = body.session!.id!;
      created.push(sessionId);

      await gotoAndSettle(page, `/dashboard/chat/${sessionId}`);
      await page
        .getByRole("button", { name: /show the session panel/i })
        .first()
        .click();
      await page.getByRole("tab", { name: "Agents" }).first().click();
      await expect(page.getByRole("button", { name: /new side chat/i })).toBeVisible();

      const posted = page.waitForResponse(
        (r) => r.url().includes("/subagents") && r.request().method() === "POST",
      );
      await page
        .getByRole("button", { name: /new side chat/i })
        .first()
        .click();
      expect((await posted).status()).toBe(201);

      await expect(page.getByRole("button", { name: /back to all agents/i })).toBeVisible();
      await expect(page.getByLabel(/ask about the main chat/i)).toBeVisible();
      await expect(page.getByText("Send answer to main chat")).toBeVisible();

      const children = await page.request.get(`/api/chat/sessions/${sessionId}/subagents`);
      const listed = (await children.json()) as {
        subagents: Array<{ origin: string | null; role: string }>;
      };
      expect(listed.subagents).toHaveLength(1);
      expect(listed.subagents[0]).toMatchObject({ origin: "side-chat", role: "scout" });
    } finally {
      await discardChatSessions(page.request, created);
      await ctx.close();
    }
  });
});
