import { expect, test, request as playwrightRequest } from "@playwright/test";
import { randomUUID } from "node:crypto";

import { getRedis, closeRedis, unregisterActiveSession } from "@/lib/redis";
import { withDb } from "./db";
import { BASE_URL } from "./env";

/**
 * Cowork sharing over the real API: a project owner adds another Saale account
 * by username or email. That account reaches the project's chats in the owner's
 * workspace until it leaves or is removed.
 */

const OWNER_EMAIL = "e2e-mobile@saale.local";
const PASSWORD = "TestPass123!";

const suffix = randomUUID().slice(0, 8);
const projectId = `cowork-e2e-project-${suffix}`;
const chatId = `cowork-e2e-chat-${suffix}`;
const ownerMessageId = `cowork-e2e-owner-message-${suffix}`;
const inviteeEmail = `cowork-e2e-${suffix}@saale.local`;
const inviteeUsername = `cowork-e2e-${suffix}`;
const projectName = `Cowork e2e ${suffix}`;

let ownerId = "";
let inviteeId = "";
let inviteeApi: Awaited<ReturnType<typeof playwrightRequest.newContext>> | null = null;

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  inviteeApi = await playwrightRequest.newContext({
    baseURL: BASE_URL,
    extraHTTPHeaders: { Origin: BASE_URL },
  });
  const signup = await inviteeApi.post("/api/auth/sign-up/email", {
    data: {
      email: inviteeEmail,
      password: PASSWORD,
      name: "Cowork Invitee",
      username: inviteeUsername,
    },
  });
  if (!signup.ok()) {
    throw new Error(`cowork e2e: sign-up failed (${signup.status()}) ${await signup.text()}`);
  }
  const signin = await inviteeApi.post("/api/auth/sign-in/email", {
    data: { email: inviteeEmail, password: PASSWORD },
  });
  expect(signin.ok()).toBeTruthy();

  await withDb(async (db) => {
    const owner = await db.user.findFirst({
      where: { email: OWNER_EMAIL },
      select: { id: true },
    });
    const invitee = await db.user.findFirst({
      where: { email: inviteeEmail },
      select: { id: true },
    });
    if (!owner || !invitee) throw new Error("cowork e2e: fixture accounts are missing");
    ownerId = owner.id;
    inviteeId = invitee.id;

    await db.coderProject.create({
      data: {
        id: projectId,
        userId: ownerId,
        name: projectName,
        slug: `cowork-e2e-${suffix}`,
        repoPath: `projects/cowork-e2e-${suffix}`,
        defaultBranch: "main",
        kind: "docs",
        chatMode: "repo",
      },
    });
    await db.chatSession.create({
      data: {
        id: chatId,
        userId: ownerId,
        projectId,
        title: "Shared plan",
        createdById: ownerId,
      },
    });
    await db.chatMessage.create({
      data: {
        id: ownerMessageId,
        sessionId: chatId,
        role: "user",
        senderId: ownerId,
        content: "Owner notes",
        createdAt: new Date("2026-01-01T10:00:00.000Z"),
      },
    });
  });
});

test.afterAll(async () => {
  try {
    await withDb(async (db) => {
      await db.coderProject.deleteMany({ where: { id: projectId } });
      await db.chatSession.deleteMany({ where: { id: chatId } });
      await db.user.deleteMany({ where: { email: inviteeEmail } });
    });
    if (ownerId) {
      await unregisterActiveSession(ownerId, chatId);
      await getRedis().del(
        `chat:pending_prompt:${chatId}`,
        `chat:send_turn:${chatId}`,
        `chat:queue_hold:${chatId}`,
        `chat:seen:${ownerId}:${chatId}`,
      );
    }
    if (inviteeId) await getRedis().del(`notifications:${inviteeId}`);
  } finally {
    await closeRedis();
    await inviteeApi?.dispose();
  }
});

test("the owner sees the project's members and tool warning", async ({ request }) => {
  const response = await request.get(`/api/coder/projects/${projectId}/members`);
  expect(response.status()).toBe(200);
  const body = (await response.json()) as {
    owner: { id: string; name: string };
    members: unknown[];
    toolCategories: Array<{ key: string; label: string }>;
  };
  expect(body.owner.id).toBe(ownerId);
  expect(body.members).toEqual([]);
  expect(body.toolCategories.length).toBeGreaterThan(0);
  expect(body.toolCategories.map((tool) => tool.label)).toContain("Terminal");
});

test("an unknown account or the owner's own address cannot be added", async ({ request }) => {
  const unknown = await request.post(`/api/coder/projects/${projectId}/members`, {
    data: { identifier: `nobody-${suffix}@saale.local` },
  });
  expect(unknown.status()).toBe(404);
  expect(((await unknown.json()) as { error: string }).error).toBe("No account found");

  const self = await request.post(`/api/coder/projects/${projectId}/members`, {
    data: { identifier: OWNER_EMAIL },
  });
  expect(self.status()).toBe(400);
});

test("adding by username grants access and notifies the invitee", async ({ request }) => {
  const added = await request.post(`/api/coder/projects/${projectId}/members`, {
    data: { identifier: inviteeUsername },
  });
  expect(added.status()).toBe(201);
  const member = ((await added.json()) as { member: { id: string; username: string } }).member;
  expect(member.id).toBe(inviteeId);
  expect(member.username).toBe(inviteeUsername);

  const duplicate = await request.post(`/api/coder/projects/${projectId}/members`, {
    data: { identifier: inviteeEmail },
  });
  expect(duplicate.status()).toBe(409);

  const notifications = await inviteeApi!.get("/api/notifications");
  expect(notifications.status()).toBe(200);
  const entries = (
    (await notifications.json()) as {
      notifications: Array<{ type: string; title: string; message: string; data: { url: string } }>;
    }
  ).notifications;
  const entry = entries.find(
    (notification) => notification.data.url === `/dashboard/coder/${projectId}`,
  );
  expect(entry).toBeTruthy();
  expect(entry?.type).toBe("collab");
  expect(entry?.message).toContain(projectName);
});

test("pins are per account on a shared chat", async ({ request }) => {
  const ownerPin = await request.patch(`/api/chat/sessions/${chatId}`, {
    data: { pinned: true },
  });
  expect(ownerPin.ok()).toBeTruthy();
  const inviteeBeforePin = await inviteeApi!.get(`/api/chat/sessions?projectId=${projectId}`);
  const inviteeBeforeBody = (await inviteeBeforePin.json()) as {
    sessions: Array<{ id: string; pinned: boolean }>;
  };
  // The owner's pin does not move the chat in the invitee's list.
  expect(inviteeBeforeBody.sessions.find((row) => row.id === chatId)?.pinned).toBe(false);

  const inviteePin = await inviteeApi!.patch(`/api/chat/sessions/${chatId}`, {
    data: { pinned: true },
  });
  expect(inviteePin.ok()).toBeTruthy();
  expect(((await inviteePin.json()) as { session: { pinned: boolean } }).session.pinned).toBe(true);

  // The invitee's pin does not move the chat in the owner's list.
  await request.patch(`/api/chat/sessions/${chatId}`, { data: { pinned: false } });
  const ownerAfter = await request.get(`/api/chat/sessions?projectId=${projectId}`);
  const ownerAfterBody = (await ownerAfter.json()) as {
    sessions: Array<{ id: string; pinned: boolean }>;
  };
  expect(ownerAfterBody.sessions.find((row) => row.id === chatId)?.pinned).toBe(false);
  const inviteeAfter = await inviteeApi!.get(`/api/chat/sessions?projectId=${projectId}`);
  const inviteeAfterBody = (await inviteeAfter.json()) as {
    sessions: Array<{ id: string; pinned: boolean }>;
  };
  expect(inviteeAfterBody.sessions.find((row) => row.id === chatId)?.pinned).toBe(true);

  await inviteeApi!.patch(`/api/chat/sessions/${chatId}`, { data: { pinned: false } });
});

test("the invitee sees the project under shared projects, not owned projects", async () => {
  const response = await inviteeApi!.get("/api/coder/projects");
  expect(response.status()).toBe(200);
  const body = (await response.json()) as {
    projects: Array<{ id: string }>;
    sharedProjects: Array<{
      id: string;
      isOwner: boolean;
      ownerName: string;
      chatCount: number;
      chats: Array<{ id: string; participants: Array<{ id: string }>; canManage: boolean }>;
    }>;
  };
  expect(body.projects.some((project) => project.id === projectId)).toBe(false);
  const shared = body.sharedProjects.find((project) => project.id === projectId);
  expect(shared).toBeTruthy();
  expect(shared?.isOwner).toBe(false);
  expect(shared?.ownerName).toBeTruthy();
  expect(shared?.chatCount).toBe(1);
  const chat = shared?.chats.find((row) => row.id === chatId);
  expect(chat?.participants.map((person) => person.id)).toEqual([ownerId]);
  expect(chat?.canManage).toBe(false);
});

test("the invitee reaches the shared chat's messages and their senders", async () => {
  const list = await inviteeApi!.get(`/api/chat/sessions?projectId=${projectId}`);
  expect(list.status()).toBe(200);
  const listBody = (await list.json()) as {
    project: { id: string; name: string };
    sessions: Array<{
      id: string;
      participants: Array<{ id: string }>;
      canManage: boolean;
    }>;
  };
  expect(listBody.project).toMatchObject({ id: projectId, name: projectName });
  const row = listBody.sessions.find((session) => session.id === chatId);
  expect(row?.participants.map((person) => person.id)).toEqual([ownerId]);
  expect(row?.canManage).toBe(false);

  const messages = await inviteeApi!.get(`/api/chat/sessions/${chatId}/messages`);
  expect(messages.status()).toBe(200);
  const body = (await messages.json()) as {
    session: { fileTarget: string; isOwner: boolean; canManage: boolean };
    messages: Array<{ id: string; content: string; sender?: { id: string } | null }>;
  };
  expect(body.session.fileTarget).toBe(`project:${projectId}`);
  expect(body.session.isOwner).toBe(false);
  expect(body.session.canManage).toBe(false);
  const ownerMessage = body.messages.find((message) => message.id === ownerMessageId);
  expect(ownerMessage?.content).toBe("Owner notes");
  expect(ownerMessage?.sender?.id).toBe(ownerId);

  const session = await inviteeApi!.get(`/api/chat/sessions/${chatId}`);
  expect(session.status()).toBe(200);
  const sessionBody = (await session.json()) as { session: Record<string, unknown> };
  expect(sessionBody.session).toMatchObject({ id: chatId, isOwner: false, canManage: false });
  expect(sessionBody.session).not.toHaveProperty("shareToken");
  expect(sessionBody.session).not.toHaveProperty("userId");

  const detail = await inviteeApi!.get(`/api/coder/projects/${projectId}`);
  expect(detail.status()).toBe(200);
  const detailBody = (await detail.json()) as {
    project: { envFiles: unknown[]; setupScript: unknown; isOwner: boolean };
  };
  expect(detailBody.project.isOwner).toBe(false);
  expect(detailBody.project.envFiles).toEqual([]);
  expect(detailBody.project.setupScript).toBeNull();
});

test("the invitee can send and clear their typing, but cannot change the project", async () => {
  // Before anything claims the chat's send turn, editing is refused for a
  // message somebody else wrote.
  const editOther = await inviteeApi!.patch(
    `/api/chat/sessions/${chatId}/messages/${ownerMessageId}`,
    { data: { content: "changed" } },
  );
  expect(editOther.status()).toBe(403);

  const sent = await inviteeApi!.post(`/api/chat/sessions/${chatId}/messages`, {
    data: { content: "Invitee says hi" },
  });
  expect(sent.status()).toBe(200);
  const sentBody = (await sent.json()) as {
    ok: boolean;
    message: { sender?: { id: string } | null; content: string };
  };
  expect(sentBody.ok).toBe(true);
  expect(sentBody.message.sender?.id).toBe(inviteeId);
  // The stored text stays clean; the third-party prefix is added only at prompt time.
  expect(sentBody.message.content).toBe("Invitee says hi");

  const typing = await inviteeApi!.post(`/api/chat/sessions/${chatId}/typing`, { data: {} });
  expect(typing.status()).toBe(204);

  const patchProject = await inviteeApi!.patch(`/api/coder/projects/${projectId}`, {
    data: { name: "Taken over" },
  });
  expect(patchProject.status()).toBe(404);

  const renameOtherChat = await inviteeApi!.patch(`/api/chat/sessions/${chatId}`, {
    data: { title: "Renamed" },
  });
  expect(renameOtherChat.status()).toBe(403);

  const toolOverride = await inviteeApi!.patch(`/api/chat/sessions/${chatId}`, {
    data: { toolConfig: { email: true } },
  });
  expect(toolOverride.status()).toBe(403);

  const deleteProject = await inviteeApi!.delete(`/api/coder/projects/${projectId}`);
  expect(deleteProject.status()).toBe(404);
});

test("leaving the project removes the invitee's access", async ({ request }) => {
  const leave = await inviteeApi!.delete(`/api/coder/projects/${projectId}/members/${inviteeId}`);
  expect(leave.status()).toBe(204);

  const projects = await inviteeApi!.get("/api/coder/projects");
  const body = (await projects.json()) as { sharedProjects: Array<{ id: string }> };
  expect(body.sharedProjects.some((project) => project.id === projectId)).toBe(false);

  const messages = await inviteeApi!.get(`/api/chat/sessions/${chatId}/messages`);
  expect(messages.status()).toBe(404);

  const ownerView = await request.get(`/api/coder/projects/${projectId}/members`);
  expect(((await ownerView.json()) as { members: unknown[] }).members).toEqual([]);

  // The owner can add by email, and remove again.
  const readd = await request.post(`/api/coder/projects/${projectId}/members`, {
    data: { identifier: inviteeEmail },
  });
  expect(readd.status()).toBe(201);
  const remove = await request.delete(`/api/coder/projects/${projectId}/members/${inviteeId}`);
  expect(remove.status()).toBe(204);
});
