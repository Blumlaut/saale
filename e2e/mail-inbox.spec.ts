import { test, expect, type Page } from "@playwright/test";

import {
  clearMailbox,
  SEEDED_ATTACHMENTS,
  SEEDED_BODY,
  SEEDED_BODY_KINDS,
  SEEDED_DRAFT_SUBJECT,
  SEEDED_IMAGE_MAIL_SUBJECT,
  SEEDED_THREAD_SUBJECT,
  SEEDED_TRASH_DRAFT_SUBJECT,
  seedMailbox,
  stubMessageBodies,
} from "./fixtures";
import { gotoAndSettle } from "./utils";

/**
 * The inbox over a mailbox the app never synced.
 *
 * Two things here are easy to get wrong without noticing: the list pages with
 * `hasMore` (which a count used to answer by scanning the whole mailbox), and
 * the search box has to name the filter the route reads.
 *
 * Seeded rows: what is under test is the query, the list and the reader, not
 * IMAP. A row carries the headers a sync stores, so every message a test opens
 * is one the reader has to fetch from the server behind `stubMessageBodies`.
 */

/** More than the 30 conversations the list asks for, so it has a second page. */
const SEEDED = 35;

let accountId = "";
/** The inbox scoped to the seeded account, so the shared database cannot leak in. */
let inbox = "";

test.beforeAll(async () => {
  accountId = await seedMailbox(SEEDED);
  inbox = `/dashboard/mail?accountId=${accountId}`;
});

test.afterAll(async () => {
  await clearMailbox();
});

// One mailbox, filled once and emptied once: the tests read it in order rather
// than each spreading a copy across workers.
test.describe.configure({ mode: "serial" });

/** The message rows of the list, told apart from the account's folder chips. */
function row(page: Page, subject: string) {
  return page.getByText(subject, { exact: true });
}

test.describe("mail inbox", () => {
  test("lists a page of the newest mail, then the rest when asked", async ({ page }) => {
    await gotoAndSettle(page, inbox);

    await expect(row(page, `seeded mail ${SEEDED}`)).toBeVisible();
    // The oldest mail is on the page after the first, not on screen yet.
    await expect(row(page, "seeded mail 1")).toHaveCount(0);

    await page.getByRole("button", { name: "Load more" }).click();

    await expect(row(page, "seeded mail 1")).toBeVisible();
    await expect(page.getByRole("button", { name: "Load more" })).toHaveCount(0);
  });

  test("filters the list by what the search box says", async ({ page }) => {
    await gotoAndSettle(page, inbox);
    await expect(row(page, `seeded mail ${SEEDED}`)).toBeVisible();

    await page.getByPlaceholder("Search emails...").fill("seeded mail 7");

    // The one match stays; the neighbours go.
    await expect(row(page, "seeded mail 7")).toBeVisible();
    await expect(row(page, `seeded mail ${SEEDED}`)).toHaveCount(0);
    await expect(page.getByText("No emails match your search")).toHaveCount(0);
  });

  test("shows who a message was copied to", async ({ page }) => {
    await stubMessageBodies(page);
    await gotoAndSettle(page, inbox);
    await row(page, `seeded mail ${SEEDED}`).click();

    await expect(page.getByText(SEEDED_BODY)).toBeVisible();
    await expect(page.getByText("Cc: watching@example.com")).toBeVisible();
  });

  test("saves an attachment's bytes when it is opened, then hands them over", async ({ page }) => {
    const messagePath = /\/api\/email\/messages\/[^/]+\/attachments$/;
    let saved: { filenames?: string[] } | null = null;
    await page.route(messagePath, (route) => {
      saved = route.request().postDataJSON() as { filenames?: string[] };
      return route.fulfill({
        json: {
          attachments: [
            {
              ...SEEDED_ATTACHMENTS[0],
              path: "mail-attachments/msg-1/seeded-invoice.pdf",
            },
          ],
        },
      });
    });
    await stubMessageBodies(page, { attachments: SEEDED_ATTACHMENTS });
    // The click ends in a download, which the browser would otherwise carry
    // out of the test.
    let handedOver = false;
    await page.route(/\/api\/files\/raw\?/, (route) => {
      handedOver = true;
      return route.fulfill({
        status: 200,
        headers: { "Content-Disposition": 'attachment; filename="seeded-invoice.pdf"' },
        body: "%PDF-1.4",
      });
    });

    await gotoAndSettle(page, inbox);
    await row(page, `seeded mail ${SEEDED}`).click();

    const file = page.getByRole("button", { name: /seeded-invoice\.pdf/ });
    await expect(file).toBeVisible();
    await expect(file).toContainText("2 KB");

    await file.click();

    await expect.poll(() => saved).toEqual({ filenames: ["seeded-invoice.pdf"] });
    await expect.poll(() => handedOver).toBe(true);
  });

  test("gathers a conversation into one row and opens all of it", async ({ page }) => {
    await stubMessageBodies(page);
    await gotoAndSettle(page, inbox);

    // Three messages, one conversation: the list shows the newest of them and
    // how many others sit under it.
    const conversation = page.getByTestId("thread-row").filter({ hasText: SEEDED_THREAD_SUBJECT });
    await expect(conversation).toHaveCount(1);
    await expect(conversation.getByText("3", { exact: true })).toBeVisible();

    await conversation.click();

    // The reader opens the whole conversation, newest message first.
    await expect(page.getByRole("heading", { name: SEEDED_THREAD_SUBJECT })).toBeVisible();
    await expect(page.getByText("3 messages")).toBeVisible();
    await expect(page.getByText("Message 1 of the conversation")).toBeVisible();
    await expect(page.getByText("Message 2 of the conversation")).toBeVisible();
    // The newest is the one the reader opened, so its body came from the server.
    await expect(page.getByText(SEEDED_BODY)).toBeVisible();

    // The To line reads the stored address list, brackets and all peeled off.
    await expect(page.getByText("To: e2e-mailbox@saale.local")).toBeVisible();
  });

  test("reads a body from the mail server when the sync stored only headers", async ({ page }) => {
    const asked: string[] = [];
    page.on("request", (request) => {
      if (/\/api\/email\/messages\/[^/]+$/.test(request.url())) asked.push(request.url());
    });
    await stubMessageBodies(page, { text: "Body read on demand" });

    await gotoAndSettle(page, inbox);
    await row(page, "seeded mail 34").click();

    await expect(page.getByText("Body read on demand")).toBeVisible();
    expect(asked).toHaveLength(1);
  });

  test("shows the image a message carries inside itself", async ({ page }) => {
    await gotoAndSettle(page, inbox);
    await row(page, SEEDED_IMAGE_MAIL_SUBJECT).click();

    // The body names the image by its content id, which a browser cannot fetch;
    // its bytes are the message's own attachment, so they arrive from a file url.
    const image = page.locator('img[src^="/api/files/raw"]');
    await expect(image).toHaveCount(1);
    await expect
      .poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth))
      .toBeGreaterThan(0);
    await expect(page.getByText(/did not load/)).toHaveCount(0);
  });

  test("draws something for every kind of body a mail arrives in", async ({ page }) => {
    await stubMessageBodies(page);
    await gotoAndSettle(page, inbox);

    for (const subject of [...SEEDED_BODY_KINDS, SEEDED_IMAGE_MAIL_SUBJECT]) {
      await row(page, subject).click();

      // Words, a picture, or the reader saying why there is neither. A blank
      // pane is the bug this guards.
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const body = document.querySelector('[data-testid="mail-body"]');
              if (!body) return 0;
              const images = Array.from(body.querySelectorAll("img")).filter(
                (image) => image.naturalWidth > 0,
              ).length;
              const note = body.querySelector('[data-testid="mail-body-note"]')?.textContent ?? "";
              return (body.textContent ?? "").trim().length + images + note.length;
            }),
          { message: `${subject} drew nothing` },
        )
        .toBeGreaterThan(0);
    }
  });

  test("reads a conversation inside the mailbox it was opened from", async ({ page }) => {
    // The trashed draft answers a mail that is in the inbox, so it is the same
    // conversation; only the trash holds it, and only there may it be read.
    await gotoAndSettle(page, `${inbox}&mailbox=trash`);
    await row(page, SEEDED_TRASH_DRAFT_SUBJECT).click();

    await expect(page.getByTestId("mail-body").last()).toBeVisible();
    await expect(page.getByText("Gelöscht · 1 message")).toBeVisible();
    await expect(page.getByText("Draft").first()).toBeVisible();

    await gotoAndSettle(page, inbox);
    await row(page, SEEDED_THREAD_SUBJECT).click();

    await expect(page.getByText("INBOX · 3 messages")).toBeVisible();
    await expect(page.getByText(SEEDED_TRASH_DRAFT_SUBJECT)).toHaveCount(0);
  });

  test("fits a mail drawn for a desktop into the phone it is read on", async ({ page }) => {
    // A letter laid out at a fixed width, the way a newsletter arrives.
    const wide = `<div style="width:600px"><table width="600"><tr><td width="600" style="padding:20px">
      <h1 style="white-space:nowrap">Advanced Renewal Notice</h1>
      <p>blumlaut.me, expires February 20, 2027 (auto-renew enabled)</p>
      <p>https://example.com/a/long/path/that/never/breaks/anywhere/because/it/has/no/spaces</p>
    </td></tr></table></div>`;
    await stubMessageBodies(page, { html: wide });
    await page.setViewportSize({ width: 390, height: 760 });

    await gotoAndSettle(page, inbox);
    await row(page, "seeded mail 34").click();
    await expect(page.getByTestId("mail-body").last()).toBeVisible();

    const outside = await page.evaluate(() => {
      const bodies = Array.from(
        document.querySelectorAll('[data-testid="mail-body"]'),
      ) as HTMLElement[];
      const body = bodies.find((element) => element.offsetParent !== null);
      if (!body) return ["no body"];
      const edge = body.getBoundingClientRect().right;
      return (Array.from(body.querySelectorAll("*")) as HTMLElement[])
        .filter((element) => element.getBoundingClientRect().right > edge + 1)
        .map((element) => `${element.tagName} "${(element.textContent ?? "").slice(0, 20)}"`);
    });

    expect(outside).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
  });

  test("sends a draft straight from the reader", async ({ page }) => {
    let sent = false;
    await page.route("**/api/email/drafts/*/send", async (route) => {
      sent = true;
      await route.fulfill({ json: { sent: true, sentFolder: "Sent" } });
    });

    await gotoAndSettle(page, `/dashboard/mail?accountId=${accountId}&mailbox=drafts`);
    await row(page, SEEDED_DRAFT_SUBJECT).click();

    await expect(page.getByRole("button", { name: /^send$/i })).toBeVisible();
    await page.getByRole("button", { name: /^send$/i }).click();

    await expect.poll(() => sent).toBe(true);
  });

  test("names the mailbox the list is showing", async ({ page }) => {
    await gotoAndSettle(page, inbox);

    // The header says where the conversations below it come from, so a scoped
    // list can be told apart from a unified one.
    await expect(page.getByRole("heading", { name: "Inbox" })).toBeVisible();
    await expect(page.getByText(/^\d[\d,]* messages/)).toBeVisible();
  });

  test("shows the account and its folders in the folder pane", async ({ page }) => {
    await gotoAndSettle(page, inbox);

    const unified = page.getByRole("region", { name: "Unified folders" });
    await expect(unified.getByRole("button", { name: /Inbox/ })).toBeVisible();
    await expect(unified.getByRole("button", { name: /Sent/ })).toBeVisible();

    // The account's own tree answers to the address it was added with.
    const accountSection = page.getByRole("region", { name: "e2e-mailbox@saale.local" });
    await expect(accountSection).toBeVisible();
    await expect(accountSection.getByRole("button", { name: /Sent/ })).toBeVisible();
  });
});
