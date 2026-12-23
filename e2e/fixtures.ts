import fs from "node:fs/promises";
import path from "node:path";

import type { Page } from "@playwright/test";

import { mailAttachmentDir } from "@/lib/email/attachments";
import { newId } from "@/lib/ids";
import { storedBodyHtml } from "@/lib/email/sanitize-html";
import { userWorkspacePath } from "@/lib/sandbox/workspace";
import { E2E_EMAIL } from "./utils";
import { withDb, type Db } from "./db";

/**
 * Fixtures a spec needs on screen: a transcript long enough to page, a mailbox
 * the inbox can list without an IMAP server.
 *
 * Both are written to the database the app under test reads, scoped to the
 * shared e2e account, and removed by the spec that made them.
 */

/** The signed-in e2e account's id, or a failure that names what is missing. */
async function e2eUserId(db: Db): Promise<string> {
  const user = await db.user.findFirst({ where: { email: E2E_EMAIL }, select: { id: true } });
  if (!user) throw new Error(`e2e: no ${E2E_EMAIL} row, did global setup run?`);
  return user.id;
}

/**
 * `count` messages in a chat, one every second from 2026-01-01, alternating
 * speaker, each named after its position so a spec can read the order off the
 * screen.
 */
export async function seedTranscript(sessionId: string, count: number): Promise<void> {
  await withDb((db) =>
    db.chatMessage.createMany({
      data: Array.from({ length: count }, (_, index) => ({
        id: newId(),
        sessionId,
        role: index % 2 === 0 ? "user" : "assistant",
        content: `seeded message ${index + 1}`,
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)),
      })),
    }),
  );
}

/** Remove a chat's messages, leaving the chat itself alone. */
export async function clearTranscript(sessionId: string): Promise<void> {
  await withDb((db) => db.chatMessage.deleteMany({ where: { sessionId } }));
}

/**
 * A user message carrying one file chip per name, in the order given.
 *
 * Non-image attachments make the order readable without a file on disk: a chip
 * has a width whatever the attachment points at.
 */
export async function seedAttachmentMessage(sessionId: string, names: string[]): Promise<void> {
  await withDb((db) =>
    db.chatMessage.create({
      data: {
        id: newId(),
        sessionId,
        role: "user",
        content: "seeded attachments",
        createdAt: new Date(Date.UTC(2026, 0, 2)),
        attachments: {
          create: names.map((fileName, index) => ({
            id: newId(),
            storageId: `e2e-${sessionId}-${index}`,
            fileName,
            mimeType: "text/plain",
            size: 1024,
            storagePath: `files/${fileName}`,
          })),
        },
      },
      select: { id: true },
    }),
  );
}

/** The body the mail server hands over when a seeded message is opened. */
export const SEEDED_BODY = "Your invoice is attached.";

/** A conversation in the seeded mailbox: three messages, one subject. */
export const SEEDED_THREAD_SUBJECT = "Quarterly numbers";
const SEEDED_THREAD_ROOT = "seeded-thread@example.com";
const SEEDED_THREAD_SENDERS = ["Ada Lovelace", "Grace Hopper", "Alan Turing"];

/**
 * The shapes a mail body arrives in, each of which once drew a blank pane: an
 * html letter with colours of its own, a plain one, a shell with nothing in it,
 * a body of spaces, entities, and a table inside a table.
 */
export const SEEDED_BODY_KINDS = [
  "seeded coloured mail",
  "seeded plain mail",
  "seeded hollow mail",
  "seeded whitespace mail",
  "seeded entity mail",
  "seeded nested table mail",
];

/** A draft waiting in the account's Drafts folder, as the composer left it. */
export const SEEDED_DRAFT_SUBJECT = "seeded draft";

/**
 * The answer the user threw away. The server parks it in the trash with its
 * \Draft flag, in the conversation the seeded thread started.
 */
export const SEEDED_TRASH_DRAFT_SUBJECT = "AW: seeded conversation";

/** A mail whose whole body is one image, whose file lives in the message itself. */
export const SEEDED_IMAGE_MAIL_SUBJECT = "seeded image mail";
const SEEDED_INLINE_IMAGE = "seeded-hero.png";
/** A red block, so a reader can tell a drawn image from an empty cell. */
const SEEDED_INLINE_IMAGE_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAHgAAAAwCAIAAABVDSmEAAAAcklEQVR4nO3QAQkAIADAMOMYx/4YxhYKd/AAZ2OvqQuN5wefBBp0K9CgW4EG3Qo06FagQbcCDboVaNCtQINuBRp0K9CgW4EG3Qo06FagQbcCDboVaNCtQINuBRp0K9CgW4EG3Qo06FagQbcCDboVaNCtDgxM47RUjRZJAAAAAElFTkSuQmCC";

/** The file that message carries. The bytes stay on the (unreachable) server. */
export const SEEDED_ATTACHMENTS = [
  {
    filename: "seeded-invoice.pdf",
    contentType: "application/pdf",
    size: 2048,
  },
];

/**
 * A mailbox the inbox can list without an IMAP server.
 *
 * The rows hold what a sync leaves behind: the headers, and no bodies. A message
 * is read from the server when someone opens it, and `stubMessageBodies` is what
 * stands in for that server.
 *
 * The account is never synced, so its password is a placeholder that no code
 * path under test ever decrypts.
 */
export async function seedMailbox(count: number): Promise<string> {
  return withDb(async (db) => {
    const userId = await e2eUserId(db);
    const email = "e2e-mailbox@saale.local";
    const account = await db.emailAccount.upsert({
      where: { userId_email: { userId, email } },
      create: {
        id: newId(),
        userId,
        email,
        imapHost: "imap.invalid",
        imapPort: 993,
        smtpHost: "smtp.invalid",
        smtpPort: 465,
        encryptedPassword: "e2e-not-a-real-credential",
        cachedFolders: ["INBOX", "Sent", "Drafts", "Gelöscht", "Junk", "Archive"],
        // The flags a real server sets, which is what the pane resolves roles from.
        specialFolders: {
          "\\Sent": "Sent",
          "\\Drafts": "Drafts",
          "\\Trash": "Gelöscht",
          "\\Junk": "Junk",
          "\\Archive": "Archive",
          "\\All": null,
        },
      },
      update: {
        cachedFolders: ["INBOX", "Sent", "Drafts", "Gelöscht", "Junk", "Archive"],
        specialFolders: {
          "\\Sent": "Sent",
          "\\Drafts": "Drafts",
          "\\Trash": "Gelöscht",
          "\\Junk": "Junk",
          "\\Archive": "Archive",
          "\\All": null,
        },
      },
      select: { id: true },
    });

    // A run that died mid-spec leaves its rows behind, and a UID is unique per
    // folder: start from empty.
    await db.emailMessage.deleteMany({ where: { accountId: account.id } });
    await db.emailMessage.createMany({
      data: Array.from({ length: count }, (_, index) => ({
        id: newId(),
        accountId: account.id,
        uid: String(index + 1),
        fromName: `Sender ${index + 1}`,
        fromEmail: `sender${index + 1}@example.com`,
        to: JSON.stringify([email]),
        subject: `seeded mail ${index + 1}`,
        date: new Date(Date.UTC(2026, 0, 1, 0, 0, index)),
        bodyPreview: `Preview of seeded mail ${index + 1}`,
        folder: "INBOX",
        // Older rows read, so the unread count in the composer is predictable.
        isRead: index !== count - 1,
        tags: [],
        // The newest row is the one a spec opens, so it carries the headers a
        // reader shows next to the body.
        ...(index === count - 1
          ? { cc: "watching@example.com", attachments: SEEDED_ATTACHMENTS }
          : {}),
      })),
    });

    // A conversation, so the list has one row for three messages and the reader
    // has a thread to open. The headers are what group them.
    await db.emailMessage.createMany({
      data: SEEDED_THREAD_SENDERS.map((sender, index) => ({
        id: newId(),
        accountId: account.id,
        uid: String(count + index + 1),
        fromName: sender,
        fromEmail: `${sender.split(" ")[0]?.toLowerCase()}@example.com`,
        to: JSON.stringify([email]),
        subject: SEEDED_THREAD_SUBJECT,
        date: new Date(Date.UTC(2026, 0, 2, 0, 0, index)),
        bodyPreview: `Message ${index + 1} of the conversation`,
        folder: "INBOX",
        isRead: index < SEEDED_THREAD_SENDERS.length - 1,
        tags: [],
        messageId: `<seeded-${index}@example.com>`,
        references:
          index === 0
            ? `<${SEEDED_THREAD_ROOT}>`
            : `<${SEEDED_THREAD_ROOT}> <seeded-${index - 1}@example.com>`,
      })),
    });

    // A newsletter that draws nothing but its own image, which lives in the
    // message and nowhere else.
    const imageMail = await db.emailMessage.create({
      data: {
        id: newId(),
        accountId: account.id,
        uid: String(count + SEEDED_THREAD_SENDERS.length + 1),
        fromName: "AVM",
        fromEmail: "news@example.com",
        to: JSON.stringify([email]),
        subject: SEEDED_IMAGE_MAIL_SUBJECT,
        date: new Date(Date.UTC(2026, 0, 3)),
        folder: "INBOX",
        isRead: true,
        tags: [],
        bodyHtml: '<div class="email-content"><img src="cid:seeded-hero@example.com" alt=""></div>',
      },
      select: { id: true },
    });

    const inlinePath = `${mailAttachmentDir(imageMail.id)}/${SEEDED_INLINE_IMAGE}`;
    const absolute = path.join(userWorkspacePath(userId), inlinePath);
    await fs.mkdir(path.dirname(absolute), { recursive: true });
    await fs.writeFile(absolute, Buffer.from(SEEDED_INLINE_IMAGE_PNG, "base64"));
    await db.emailMessage.update({
      where: { id: imageMail.id },
      data: {
        attachments: [
          {
            filename: SEEDED_INLINE_IMAGE,
            contentType: "image/png",
            size: 171,
            contentId: "seeded-hero@example.com",
            path: inlinePath,
          },
        ],
      },
    });

    await db.emailMessage.createMany({
      data: [
        {
          subject: "seeded coloured mail",
          bodyHtml: storedBodyHtml(
            '<div class="email-content"><table width="1200"><tr><td style="background:#f5f5f5;padding:12px"><font color="black"><b>Angebot</b></font><p style="color:#000000">Gültig bis Freitag.</p></td></tr></table></div>',
          ),
        },
        { subject: "seeded plain mail", bodyText: "Nur Text.\nZweite Zeile." },
        {
          subject: "seeded hollow mail",
          bodyHtml: storedBodyHtml('<div class="email-content"> </div>'),
        },
        { subject: "seeded whitespace mail", bodyText: "   \n\t  " },
        {
          subject: "seeded entity mail",
          bodyHtml: storedBodyHtml(
            '<div class="email-content"><p>Gr&uuml;&szlig;e&nbsp;aus&nbsp;K&ouml;ln &amp; Berlin</p><p><a href="https://example.com">Zum Konto</a></p></div>',
          ),
        },
        {
          subject: "seeded nested table mail",
          bodyHtml: storedBodyHtml(
            '<div class="email-content"><table><tr><td><table><tr><td><table><tr><td style="font-size:11px;color:#777">Kleinste Schrift im Inneren</td></tr></table></td></tr></table></td></tr></table></div>',
          ),
        },
      ].map((entry, index) => ({
        id: newId(),
        accountId: account.id,
        uid: String(count + SEEDED_THREAD_SENDERS.length + 2 + index),
        fromName: "Shop",
        fromEmail: "shop@example.com",
        to: JSON.stringify([email]),
        date: new Date(Date.UTC(2026, 0, 6, 0, 0, index)),
        folder: "INBOX",
        isRead: true,
        tags: [],
        ...entry,
      })),
    });

    await db.emailMessage.create({
      data: {
        id: newId(),
        accountId: account.id,
        uid: "1",
        fromName: null,
        fromEmail: email,
        to: JSON.stringify(["ada@example.com"]),
        subject: SEEDED_TRASH_DRAFT_SUBJECT,
        date: new Date(Date.UTC(2026, 0, 7, 12)),
        folder: "Gelöscht",
        isRead: true,
        isDraft: true,
        tags: [],
        bodyText: "Der Entwurf, den ich verworfen habe.",
        bodyPreview: "Der Entwurf, den ich verworfen habe.",
        messageId: "<seeded-trash-draft@example.com>",
        references: `<${SEEDED_THREAD_ROOT}> <seeded-1@example.com>`,
      },
    });

    await db.emailMessage.create({
      data: {
        id: newId(),
        accountId: account.id,
        uid: String(count + SEEDED_THREAD_SENDERS.length + 9),
        fromName: null,
        fromEmail: email,
        to: JSON.stringify(["ada@example.com"]),
        subject: SEEDED_DRAFT_SUBJECT,
        date: new Date(Date.UTC(2026, 0, 7)),
        folder: "Drafts",
        isRead: true,
        tags: [],
        bodyText: "Der Text des Entwurfs.",
        bodyPreview: "Der Text des Entwurfs.",
        messageId: "<seeded-draft@example.com>",
      },
    });

    return account.id;
  });
}

/**
 * The mail server behind `seedMailbox`, for the message a reader opens.
 *
 * Holding the body back is what a mailbox that was only synced does, and it is
 * the reader's job to ask for it.
 */
export async function stubMessageBodies(
  page: Page,
  options: { text?: string; html?: string; attachments?: unknown[] } = {},
): Promise<void> {
  const text = options.text ?? SEEDED_BODY;
  await page.route(/\/api\/email\/messages\/[^/]+$/, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    await route.fulfill({
      json: {
        message: {
          bodyHtml: options.html ?? null,
          bodyText: text,
          bodyPreview: text,
          attachments: options.attachments ?? [],
        },
      },
    });
  });
}

/** Drop the seeded mailbox and its messages. */
export async function clearMailbox(): Promise<void> {
  await withDb(async (db) => {
    const userId = await e2eUserId(db);
    await db.emailAccount.deleteMany({
      where: { userId, email: "e2e-mailbox@saale.local" },
    });
  });
}
