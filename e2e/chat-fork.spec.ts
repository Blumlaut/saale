import fs from "node:fs/promises";
import path from "node:path";

import { test, expect, type APIRequestContext, type Page } from "@playwright/test";

import { getSessionDir } from "@/lib/pi/agent-pool";
import { newId } from "@/lib/ids";
import { closeRedis, registerActiveSession, unregisterActiveSession } from "@/lib/redis";
import { userWorkspacePath } from "@/lib/sandbox/workspace";
import { withDb } from "./db";
import {
  E2E_EMAIL,
  createChatSession,
  discardChatSessions,
  gotoAndSettle,
  sessionContext,
} from "./utils";

/**
 * Branching a chat at one of its answers.
 *
 * A fork is two cuts that have to agree: the rows the page shows and the Pi
 * transcript the agent will read. What this guards: the action under an answer
 * group, the page it lands on, the transcript on disk, the attachment a fork
 * shares, and the refusals for chats that cannot be branched.
 */

const STAMP = "2026-01-01T00:00:00.000Z";

interface Turn {
  role: "user" | "assistant";
  text: string;
  /** A tool call the turn made, which the next transcript entry answers. */
  tool?: { id: string; name: string; result: string };
  attachment?: {
    id: string;
    storageId: string;
    fileName: string;
    mimeType: string;
    size: number;
    storagePath: string;
  };
}

interface TranscriptEntry {
  type: string;
  id: string;
  cwd?: string;
  message?: { role?: string; content?: Array<{ text?: string }> };
}

async function e2eUserId(): Promise<string> {
  return withDb(async (db) => {
    const user = await db.user.findFirst({ where: { email: E2E_EMAIL }, select: { id: true } });
    if (!user) throw new Error(`e2e: no ${E2E_EMAIL} row in the database`);
    return user.id;
  });
}

/** The Pi JSONL for a conversation, chained the way the agent's own session wrote it. */
function transcriptText(cwd: string, turns: readonly Turn[]): string {
  let parentId: string | null = null;
  const entries: unknown[] = [
    { type: "session", version: 3, id: "e2e-source", timestamp: STAMP, cwd },
  ];
  for (const turn of turns) {
    const id = `entry-${entries.length}`;
    if (turn.role === "user") {
      entries.push({
        type: "message",
        id,
        parentId,
        timestamp: STAMP,
        message: { role: "user", content: [{ type: "text", text: turn.text }] },
      });
      parentId = id;
      continue;
    }
    const content: unknown[] = [{ type: "text", text: turn.text }];
    if (turn.tool) {
      content.push({ type: "toolCall", id: turn.tool.id, name: turn.tool.name, arguments: {} });
    }
    entries.push({
      type: "message",
      id,
      parentId,
      timestamp: STAMP,
      message: { role: "assistant", content },
    });
    parentId = id;
    if (turn.tool) {
      const resultId = `entry-${entries.length}`;
      entries.push({
        type: "message",
        id: resultId,
        parentId,
        timestamp: STAMP,
        message: {
          role: "toolResult",
          toolCallId: turn.tool.id,
          toolName: turn.tool.name,
          content: [{ type: "text", text: turn.tool.result }],
          isError: false,
        },
      });
      parentId = resultId;
    }
  }
  return `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`;
}

/** Seed a chat's rows and the transcript the agent reads for it. Returns the row ids. */
async function seedChat(
  userId: string,
  sessionId: string,
  turns: readonly Turn[],
): Promise<string[]> {
  const messageIds = await withDb(async (db) => {
    const ids: string[] = [];
    for (const [index, turn] of turns.entries()) {
      const row = await db.chatMessage.create({
        data: {
          id: newId(),
          sessionId,
          role: turn.role,
          content: turn.text,
          createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)),
          ...(turn.tool
            ? {
                toolCalls: JSON.stringify([
                  {
                    id: turn.tool.id,
                    name: turn.tool.name,
                    args: {},
                    result: turn.tool.result,
                    isError: false,
                  },
                ]),
              }
            : {}),
          ...(turn.attachment ? { attachments: { create: turn.attachment } } : {}),
        },
        select: { id: true },
      });
      ids.push(row.id);
    }
    return ids;
  });

  await writeTranscript(userId, sessionId, turns);
  return messageIds;
}

/** Replace a chat's transcript with the given turns, as the agent's session would have left it. */
async function writeTranscript(
  userId: string,
  sessionId: string,
  turns: readonly Turn[],
): Promise<void> {
  const dir = getSessionDir(userId, sessionId);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(dir, "2026-01-01T00-00-00-000Z_e2e.jsonl"),
    transcriptText(dir, turns),
  );
}

/** The entries of the transcript the agent resumes for a chat. */
async function transcriptEntries(dir: string): Promise<TranscriptEntry[]> {
  const newest = (await fs.readdir(dir))
    .filter((name) => name.endsWith(".jsonl"))
    .sort()
    .at(-1);
  if (!newest) throw new Error(`e2e: no transcript in ${dir}`);
  const raw = await fs.readFile(path.join(dir, newest), "utf8");
  return raw
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as TranscriptEntry);
}

function messageEntries(entries: readonly TranscriptEntry[]): TranscriptEntry[] {
  return entries.filter((entry) => entry.type === "message");
}

function messageRoles(entries: readonly TranscriptEntry[]): Array<string | undefined> {
  return messageEntries(entries).map((entry) => entry.message?.role);
}

function messageTexts(entries: readonly TranscriptEntry[]): string[] {
  return messageEntries(entries).map((entry) =>
    (entry.message?.content ?? []).map((part) => part.text ?? "").join(""),
  );
}

/** The action under the answer group that ends with the given text. */
function branchFrom(page: Page, text: string) {
  return page
    .locator("[data-transcript-column]")
    .filter({ hasText: text })
    .getByRole("button", { name: "Branch from here" });
}

/** Wait for the branch's page and hand back the new chat id. */
async function landedOnBranch(page: Page, sourceId: string): Promise<string> {
  await page.waitForURL(
    (url) =>
      url.pathname.startsWith("/dashboard/chat/") && url.pathname !== `/dashboard/chat/${sourceId}`,
  );
  return page.url().split("/").pop() as string;
}

interface ApiMessage {
  id: string;
  content: string;
  attachments?: { storageId: string }[];
}

async function chatMessages(request: APIRequestContext, sessionId: string): Promise<ApiMessage[]> {
  const response = await request.get(`/api/chat/sessions/${sessionId}/messages`);
  expect(response.ok()).toBeTruthy();
  const body = (await response.json()) as { messages: ApiMessage[] };
  return body.messages;
}

test.describe("chat fork", () => {
  let userId = "";
  const seeded: string[] = [];
  const projects: string[] = [];

  test.beforeAll(async () => {
    userId = await e2eUserId();
  });

  test.afterEach(async ({ request }) => {
    await discardChatSessions(request, seeded.splice(0, seeded.length));
    const gone = projects.splice(0, projects.length);
    if (gone.length > 0) {
      await withDb((db) => db.coderProject.deleteMany({ where: { id: { in: gone } } }));
    }
  });

  test.afterAll(async () => {
    await closeRedis();
  });

  test("branches at an answer from its group and opens the new chat", async ({
    request,
    browser,
  }) => {
    const sourceId = await createChatSession(request, "e2e fork from the answer");
    seeded.push(sourceId);
    await seedChat(userId, sourceId, [
      { role: "user", text: "the first question" },
      { role: "assistant", text: "the first answer" },
      { role: "user", text: "the second question" },
      { role: "assistant", text: "the second answer" },
    ]);

    const ctx = await sessionContext(browser, { viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    try {
      await gotoAndSettle(page, `/dashboard/chat/${sourceId}`);

      const branch = branchFrom(page, "the first answer");
      await expect(branch).toBeVisible();
      await page
        .locator("[data-transcript-column]")
        .filter({ hasText: "the first answer" })
        .hover();
      await branch.click();

      const newId = await landedOnBranch(page, sourceId);
      seeded.push(newId);
      await expect(page.getByText("Started a new chat from here")).toBeVisible();

      // The new chat holds the conversation up to the answer that was picked.
      await expect(page.getByText("the first question", { exact: true })).toBeVisible();
      await expect(page.getByText("the first answer", { exact: true })).toBeVisible();
      await expect(page.getByText("the second answer", { exact: true })).toHaveCount(0);

      // The transcript names its own directory, or the agent would resume none of it.
      const dir = getSessionDir(userId, newId);
      const entries = await transcriptEntries(dir);
      expect(entries[0]?.cwd).toBe(dir);
      expect(messageTexts(entries)).toEqual(["the first question", "the first answer"]);

      // The source chat still has everything it had.
      expect((await chatMessages(request, sourceId)).map((m) => m.content)).toEqual([
        "the first question",
        "the first answer",
        "the second question",
        "the second answer",
      ]);
    } finally {
      await ctx.close();
    }
  });

  test("says why when the chat has no transcript on disk", async ({ request, browser }) => {
    const sourceId = await createChatSession(request, "e2e fork without a transcript");
    seeded.push(sourceId);
    await withDb((db) =>
      db.chatMessage.createMany({
        data: [
          {
            id: newId(),
            sessionId: sourceId,
            role: "user",
            content: "was this recorded",
            createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, 0)),
          },
          {
            id: newId(),
            sessionId: sourceId,
            role: "assistant",
            content: "nothing to branch from",
            createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, 1)),
          },
        ],
      }),
    );

    const ctx = await sessionContext(browser, { viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    try {
      await gotoAndSettle(page, `/dashboard/chat/${sourceId}`);
      const branch = branchFrom(page, "nothing to branch from");
      await expect(branch).toBeVisible();
      await branch.click();

      await expect(
        page.getByText("This chat has no saved transcript to branch from"),
      ).toBeVisible();
      expect(new URL(page.url()).pathname).toBe(`/dashboard/chat/${sourceId}`);
    } finally {
      await ctx.close();
    }
  });

  test("cuts the transcript after the turn's tool result", async ({ request }) => {
    const sourceId = await createChatSession(request, "e2e fork with a tool turn");
    seeded.push(sourceId);
    const ids = await seedChat(userId, sourceId, [
      { role: "user", text: "check the file" },
      {
        role: "assistant",
        text: "checking it",
        tool: { id: "call-1", name: "read", result: "the file contents" },
      },
      { role: "user", text: "and now" },
      { role: "assistant", text: "done reading" },
    ]);

    const first = await request.post(`/api/chat/sessions/${sourceId}/fork`, {
      data: { messageId: ids[1] },
    });
    expect(first.status()).toBe(200);
    const forked = (await first.json()) as { sessionId: string; href: string };
    seeded.push(forked.sessionId);
    expect(forked.href).toBe(`/dashboard/chat/${forked.sessionId}`);

    const cut = await transcriptEntries(getSessionDir(userId, forked.sessionId));
    expect(messageRoles(cut)).toEqual(["user", "assistant", "toolResult"]);
    expect(messageTexts(cut)).toEqual(["check the file", "checking it", "the file contents"]);
    expect((await chatMessages(request, forked.sessionId)).map((m) => m.content)).toEqual([
      "check the file",
      "checking it",
    ]);

    // The branch is a transcript the next fork can read, so branch it again.
    const forkedMessages = await chatMessages(request, forked.sessionId);
    const again = await request.post(`/api/chat/sessions/${forked.sessionId}/fork`, {
      data: { messageId: forkedMessages[1]?.id },
    });
    expect(again.status()).toBe(200);
    const nested = (await again.json()) as { sessionId: string };
    seeded.push(nested.sessionId);
    expect(messageTexts(await transcriptEntries(getSessionDir(userId, nested.sessionId)))).toEqual([
      "check the file",
      "checking it",
      "the file contents",
    ]);

    // Branching at the last answer keeps the whole conversation.
    const full = await request.post(`/api/chat/sessions/${sourceId}/fork`, {
      data: { messageId: ids[3] },
    });
    expect(full.status()).toBe(200);
    const whole = (await full.json()) as { sessionId: string };
    seeded.push(whole.sessionId);
    expect(messageRoles(await transcriptEntries(getSessionDir(userId, whole.sessionId)))).toEqual([
      "user",
      "assistant",
      "toolResult",
      "user",
      "assistant",
    ]);
  });

  test("refuses a user message, an unknown chat and a chat mid-answer", async ({ request }) => {
    const sourceId = await createChatSession(request, "e2e fork refusals");
    seeded.push(sourceId);
    const ids = await seedChat(userId, sourceId, [
      { role: "user", text: "the question" },
      { role: "assistant", text: "the answer" },
      { role: "assistant", text: "an answer the transcript never saw" },
    ]);
    // A transcript that fell behind the rows: the last answer has no entry to cut at.
    await writeTranscript(userId, sourceId, [
      { role: "user", text: "the question" },
      { role: "assistant", text: "the answer" },
    ]);

    const onUser = await request.post(`/api/chat/sessions/${sourceId}/fork`, {
      data: { messageId: ids[0] },
    });
    expect(onUser.status()).toBe(400);
    expect(await onUser.json()).toEqual({ error: "Pick a message the assistant wrote" });

    const unknownChat = await request.post(`/api/chat/sessions/${crypto.randomUUID()}/fork`, {
      data: { messageId: ids[1] },
    });
    expect(unknownChat.status()).toBe(404);

    const unknownMessage = await request.post(`/api/chat/sessions/${sourceId}/fork`, {
      data: { messageId: crypto.randomUUID() },
    });
    expect(unknownMessage.status()).toBe(404);

    const missingPoint = await request.post(`/api/chat/sessions/${sourceId}/fork`, {
      data: { messageId: ids[2] },
    });
    expect(missingPoint.status()).toBe(409);
    expect(await missingPoint.json()).toEqual({
      error: "This chat's history could not be read at that message",
    });

    await registerActiveSession(userId, sourceId);
    try {
      const busy = await request.post(`/api/chat/sessions/${sourceId}/fork`, {
        data: { messageId: ids[1] },
      });
      expect(busy.status()).toBe(409);
      expect(await busy.json()).toEqual({
        error: "A response is already being generated. Please wait.",
      });
    } finally {
      await unregisterActiveSession(userId, sourceId);
    }

    const afterAnswer = await request.post(`/api/chat/sessions/${sourceId}/fork`, {
      data: { messageId: ids[1] },
    });
    expect(afterAnswer.status()).toBe(200);
    const forked = (await afterAnswer.json()) as { sessionId: string };
    seeded.push(forked.sessionId);
  });

  test("refuses a subagent's chat and offers no branch on it", async ({ request, browser }) => {
    const parentId = await createChatSession(request, "e2e fork subagent parent");
    seeded.push(parentId);
    const childId = await withDb(async (db) => {
      const child = await db.chatSession.create({
        data: {
          id: newId(),
          userId,
          title: "scout the repo",
          titleSource: "user",
          parentSessionId: parentId,
          agentRole: "scout",
        },
      });
      return child.id;
    });
    // The parent's delete takes its subagent with it.
    const ids = await seedChat(userId, childId, [
      { role: "user", text: "look around" },
      { role: "assistant", text: "found the entry point" },
    ]);

    const fork = await request.post(`/api/chat/sessions/${childId}/fork`, {
      data: { messageId: ids[1] },
    });
    expect(fork.status()).toBe(409);
    expect(await fork.json()).toEqual({
      error: "This chat was started by a subagent and cannot be branched",
    });

    const ctx = await sessionContext(browser, { viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    try {
      await gotoAndSettle(page, `/dashboard/chat/${childId}`);
      await expect(page.getByText("found the entry point", { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Copy response" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Branch from here" })).toHaveCount(0);
    } finally {
      await ctx.close();
    }
  });

  test("shares an attachment with its source and drops the file with the last chat", async ({
    request,
  }) => {
    const sourceId = await createChatSession(request, "e2e fork with an attachment");
    seeded.push(sourceId);
    const storagePath = `files/e2e-fork-${sourceId}.txt`;
    const attachmentFile = path.join(userWorkspacePath(userId), storagePath);
    await fs.mkdir(path.dirname(attachmentFile), { recursive: true });
    await fs.writeFile(attachmentFile, "kept by the branch");

    const ids = await seedChat(userId, sourceId, [
      {
        role: "user",
        text: "look at this file",
        attachment: {
          id: newId(),
          storageId: `e2e-fork-attachment-${sourceId}`,
          fileName: "branch.txt",
          mimeType: "text/plain",
          size: 19,
          storagePath,
        },
      },
      { role: "assistant", text: "read it" },
    ]);

    const fork = await request.post(`/api/chat/sessions/${sourceId}/fork`, {
      data: { messageId: ids[1] },
    });
    expect(fork.status()).toBe(200);
    const forked = (await fork.json()) as { sessionId: string };
    seeded.push(forked.sessionId);

    // The fork serves the same file under an id of its own.
    const forkedMessages = await chatMessages(request, forked.sessionId);
    const storageId = forkedMessages[0]?.attachments?.[0]?.storageId;
    expect(storageId).toBeTruthy();

    const served = await request.get(`/api/chat/attachments/${storageId}`);
    expect(served.status()).toBe(200);
    expect(await served.text()).toBe("kept by the branch");

    // Deleting the source leaves the file for the chat that still names it.
    const del = await request.post("/api/chat/sessions/delete", { data: { ids: [sourceId] } });
    expect(del.ok()).toBe(true);
    await expect
      .poll(() => withDb((db) => db.chatSession.findFirst({ where: { id: sourceId } })), {
        timeout: 15_000,
      })
      .toBeNull();

    expect((await request.get(`/api/chat/attachments/${storageId}`)).status()).toBe(200);
    expect((await fs.stat(attachmentFile)).size).toBeGreaterThan(0);

    // Deleting the fork too takes the file with it.
    const delFork = await request.post("/api/chat/sessions/delete", {
      data: { ids: [forked.sessionId] },
    });
    expect(delFork.ok()).toBe(true);
    await expect
      .poll(() => withDb((db) => db.chatSession.findFirst({ where: { id: forked.sessionId } })), {
        timeout: 15_000,
      })
      .toBeNull();
    await expect
      .poll(() =>
        fs.stat(attachmentFile).then(
          () => "present",
          () => "gone",
        ),
      )
      .toBe("gone");
  });

  test("lands a project chat's branch in the same project", async ({ request }) => {
    const seededProject = await withDb(async (db) => {
      const project = await db.coderProject.create({
        data: {
          id: newId(),
          userId,
          name: "e2e fork project",
          slug: `e2e-fork-project-${Date.now()}`,
          repoPath: `projects/e2e-fork-${Date.now()}`,
        },
      });
      return project.id;
    });
    projects.push(seededProject);
    const chatId = await withDb(async (db) => {
      const chat = await db.chatSession.create({
        data: {
          id: newId(),
          userId,
          title: "e2e fork project chat",
          titleSource: "user",
          projectId: seededProject,
        },
      });
      return chat.id;
    });
    seeded.push(chatId);
    const ids = await seedChat(userId, chatId, [
      { role: "user", text: "project question" },
      { role: "assistant", text: "project answer" },
    ]);

    const fork = await request.post(`/api/chat/sessions/${chatId}/fork`, {
      data: { messageId: ids[1] },
    });
    expect(fork.status()).toBe(200);
    const forked = (await fork.json()) as { sessionId: string; href: string };
    seeded.push(forked.sessionId);
    expect(forked.href).toBe(`/dashboard/coder/${seededProject}/${forked.sessionId}`);
  });

  test("branches on a phone and lands without side-scroll", async ({ request, browser }) => {
    const sourceId = await createChatSession(request, "e2e fork on a phone");
    seeded.push(sourceId);
    await seedChat(userId, sourceId, [
      { role: "user", text: "the mobile question" },
      { role: "assistant", text: "the mobile answer" },
    ]);

    const ctx = await sessionContext(browser, {
      viewport: { width: 375, height: 667 },
      hasTouch: true,
    });
    const page = await ctx.newPage();
    try {
      await gotoAndSettle(page, `/dashboard/chat/${sourceId}`);
      const branch = branchFrom(page, "the mobile answer");
      await expect(branch).toBeVisible();
      await branch.click();

      const newId = await landedOnBranch(page, sourceId);
      seeded.push(newId);
      await expect(page.getByText("the mobile answer", { exact: true })).toBeVisible();

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
    } finally {
      await ctx.close();
    }
  });
});
