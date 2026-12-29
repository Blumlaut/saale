import { expect, test, type Browser, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import path from "node:path";

import { gotoAndSettle, sessionContext } from "./utils";

/**
 * Cowork in the browser: shared projects in the index, the owner's members tab,
 * and a shared chat with attributed messages, teammate avatars and a typing
 * indicator. The API is stubbed because what is under test is the UI contract.
 */

const NOW = "2026-01-01T09:00:00.000Z";
const OWNED_ID = "e2e-owned-project";
const SHARED_ID = "e2e-shared-project";
const SHARED_DOCS_ID = "e2e-shared-docs";
const SHARED_CHAT_ID = "e2e-shared-chat";
const SHARED_DOCS_CHAT_ID = "e2e-shared-docs-chat";
const WORKTREE = "worktrees/e2e-shared/c-1a2b3c4d";
const BRANCH = "wt/c-1a2b3c4d-plan-the-migration";

function avatar(color: string, initials: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="32" fill="${color}"/><text x="32" y="41" font-family="Arial, Helvetica, sans-serif" font-size="26" font-weight="700" fill="#ffffff" text-anchor="middle">${initials}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

const MARA = { id: "user-mara", name: "Mara Lind", image: avatar("#b45309", "ML") };
const THEO = { id: "user-theo", name: "Theo Park", image: avatar("#0f766e", "TP") };
const OWNER = {
  id: "user-owned",
  name: "E2E Mobile",
  username: "e2e-mobile",
  image: avatar("#4d7c0f", "EM"),
} as const;

const OWNED_PROJECT = {
  id: OWNED_ID,
  name: "Release checklist",
  slug: "release-checklist",
  repoPath: "projects/release-checklist",
  defaultBranch: "main",
  kind: "code",
  chatMode: "worktree",
  isOwner: true,
  worktreeCount: 1,
  chatCount: 1,
  unreadChatCount: 0,
  isGenerating: false,
  lastActivityAt: NOW,
  chats: [],
};

const SHARED_CHAT_ROW = {
  id: SHARED_CHAT_ID,
  title: "Plan the migration",
  lastActivityAt: NOW,
  unread: true,
  pinned: true,
  isGenerating: false,
  origin: "user",
  deleting: false,
  archiving: false,
  deleteError: null,
  deleteErrorCode: null,
  archiveError: null,
  archiveErrorCode: null,
  worktree: { path: WORKTREE, branch: BRANCH, status: "active" },
  pullRequest: null,
  participants: [MARA, THEO],
  canManage: false,
};

const SHARED_PROJECT = {
  id: SHARED_ID,
  name: "Q4 launch",
  slug: "q4-launch",
  repoPath: "projects/q4-launch",
  defaultBranch: "main",
  kind: "code",
  chatMode: "worktree",
  isOwner: false,
  ownerName: "Mara Lind",
  worktreeCount: 1,
  chatCount: 1,
  unreadChatCount: 1,
  isGenerating: false,
  lastActivityAt: NOW,
  chats: [SHARED_CHAT_ROW],
};

const SHARED_DOCS_PROJECT = {
  id: SHARED_DOCS_ID,
  name: "Launch notes",
  slug: "launch-notes",
  repoPath: "projects/launch-notes",
  defaultBranch: "main",
  kind: "docs",
  chatMode: "repo",
  isOwner: false,
  ownerName: "Mara Lind",
  worktreeCount: 0,
  chatCount: 1,
  unreadChatCount: 0,
  isGenerating: false,
  lastActivityAt: NOW,
  chats: [],
};

const SESSION_STATUS = {
  deleting: false,
  worktree: { path: WORKTREE, branch: BRANCH, baseSha: "0".repeat(40), mode: "worktree" },
  project: {
    id: SHARED_ID,
    name: SHARED_PROJECT.name,
    slug: SHARED_PROJECT.slug,
    repoPath: SHARED_PROJECT.repoPath,
    kind: "code",
  },
  branch: BRANCH,
  head: "1".repeat(40),
  upstream: "",
  ahead: 1,
  behind: 0,
  changes: [
    {
      path: "src/app/api/auth/route.ts",
      originalPath: null,
      added: 18,
      deleted: 4,
      staged: false,
      unstaged: true,
      untracked: false,
      conflicted: false,
    },
  ],
  commits: [
    {
      sha: "abcdef1234567890",
      shortSha: "abcdef1",
      subject: "Move the auth route into the app router",
      date: NOW,
      author: "Mara Lind",
      refs: [],
      pushed: false,
    },
  ],
  commitsTruncated: false,
  remotes: [{ name: "origin", url: "git@github.com:acme/q4-launch.git" }],
  stashes: 0,
  scripts: [],
};

const SHARED_MESSAGES = [
  {
    id: "m-owner-1",
    role: "user",
    content:
      "I moved the auth route into `src/app/api/auth/route.ts`. Can you check how the session cookie is set?",
    createdAt: "2026-01-01T08:42:00.000Z",
    sender: MARA,
    attachments: undefined,
    thinking: undefined,
    toolCalls: undefined,
    parentMessageId: undefined,
  },
  {
    id: "m-assistant-1",
    role: "assistant",
    content:
      "The cookie is set with `SameSite=Lax`, which is fine for the same-origin callback. I would keep it there and add a test for the expired-session path.",
    createdAt: "2026-01-01T08:42:30.000Z",
    attachments: undefined,
    thinking: undefined,
    toolCalls: undefined,
    parentMessageId: undefined,
  },
  {
    id: "m-own-1",
    role: "user",
    content: "I'll update the tests on my end, thanks!",
    createdAt: "2026-01-01T08:44:00.000Z",
    sender: { id: OWNER.id, name: OWNER.name, image: OWNER.image },
    attachments: undefined,
    thinking: undefined,
    toolCalls: undefined,
    parentMessageId: undefined,
  },
  {
    id: "m-other-1",
    role: "user",
    content: "Added the expiry test in `tests/auth.test.ts`, ready for review.",
    createdAt: "2026-01-01T08:46:00.000Z",
    sender: THEO,
    attachments: undefined,
    thinking: undefined,
    toolCalls: undefined,
    parentMessageId: undefined,
  },
  {
    id: "m-assistant-2",
    role: "assistant",
    content: "Got it. The test covers both the expired cookie and a rotated token.",
    createdAt: "2026-01-01T08:46:20.000Z",
    attachments: undefined,
    thinking: undefined,
    toolCalls: undefined,
    parentMessageId: undefined,
  },
];

/** The composer's stream: one typing notice from Theo, then the connection ends. */
function streamBody(): string {
  return `event: typing\ndata: ${JSON.stringify({ userId: THEO.id, name: THEO.name })}\n\n`;
}

interface CoworkMockState {
  sharedVisible: boolean;
  members: Array<{ id: string; name: string; username: string | null; image: string | null }>;
  requests: string[];
}

/** Every API route the cowork UI reads, stubbed with stateful list answers. */
async function mockCowork(page: Page): Promise<CoworkMockState> {
  const state: CoworkMockState = {
    sharedVisible: true,
    members: [{ id: THEO.id, name: THEO.name, username: "theo", image: THEO.image }],
    requests: [],
  };
  page.on("request", (request) => state.requests.push(request.url()));

  // The signed-in account the avatars and composer read.
  await page.route(/\/api\/auth\/get-session$/, (route) =>
    route.fulfill({
      json: { user: { id: OWNER.id, name: OWNER.name, image: OWNER.image } },
    }),
  );

  // The projects index and the shell that lists what a person can use.
  await page.route(/\/api\/coder\/projects$/, (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    return route.fulfill({
      json: {
        projects: [OWNED_PROJECT],
        sharedProjects: state.sharedVisible ? [SHARED_PROJECT, SHARED_DOCS_PROJECT] : [],
      },
    });
  });
  await page.route(/\/api\/settings$/, (route) =>
    route.fulfill({ json: { settings: { coderToolConfig: null } } }),
  );

  // A chat's model picker lists the project owner's models.
  await page.route(/\/api\/providers\/models\?/, (route) =>
    route.fulfill({
      json: {
        providers: [{ id: "anthropic", name: "Anthropic" }],
        models: {
          anthropic: [{ id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" }],
        },
      },
    }),
  );

  // The owner's project settings sheet, and its Members tab.
  await page.route(new RegExp(`/api/coder/projects/${OWNED_ID}$`), (route) =>
    route.fulfill({
      json: {
        project: {
          id: OWNED_ID,
          name: OWNED_PROJECT.name,
          slug: OWNED_PROJECT.slug,
          repoPath: OWNED_PROJECT.repoPath,
          defaultBranch: "main",
          originUrl: null,
          envFiles: [],
          setupScript: null,
          toolConfig: {},
          kind: "code",
          chatMode: "worktree",
          isOwner: true,
          triageEnabled: false,
          triageModel: null,
          triageTimeoutMinutes: 15,
          triageLabels: [],
        },
        chats: [],
      },
    }),
  );
  await page.route(new RegExp(`/api/coder/projects/${OWNED_ID}/members$`), (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({
        json: {
          owner: {
            id: OWNER.id,
            name: OWNER.name,
            username: OWNER.username,
            image: OWNER.image,
          },
          members: state.members,
          toolCategories: [
            { key: "terminal", label: "Terminal" },
            { key: "web", label: "Web" },
            { key: "memory", label: "Memory" },
            { key: "settings", label: "Settings" },
            { key: "mcp", label: "MCP" },
            { key: "subagent", label: "Subagents" },
          ],
        },
      });
    }
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON() as { identifier: string };
      if (body.identifier !== "mara") {
        return route.fulfill({ status: 404, json: { error: "No account found" } });
      }
      state.members = [
        ...state.members,
        { id: MARA.id, name: MARA.name, username: "mara", image: MARA.image },
      ];
      return route.fulfill({
        status: 201,
        json: {
          member: { id: MARA.id, name: MARA.name, username: "mara", image: MARA.image },
        },
      });
    }
    return route.fallback();
  });
  await page.route(new RegExp(`/api/coder/projects/${OWNED_ID}/members/[^/]+$`), (route) => {
    if (route.request().method() !== "DELETE") return route.fallback();
    const id = route.request().url().split("/").pop() ?? "";
    state.members = state.members.filter((member) => member.id !== id);
    return route.fulfill({ status: 204 });
  });
  await page.route(new RegExp(`/api/coder/projects/${SHARED_ID}/members/[^/]+$`), (route) => {
    if (route.request().method() !== "DELETE") return route.fallback();
    state.requests.push(`leave:${route.request().url()}`);
    return route.fulfill({ status: 204 });
  });

  // A shared project's page and its chats.
  await page.route(new RegExp(`/api/coder/projects/${SHARED_ID}$`), (route) =>
    route.fulfill({
      json: {
        project: {
          ...SHARED_PROJECT,
          originUrl: null,
          envFiles: [],
          setupScript: null,
          toolConfig: {},
          triageEnabled: false,
          triageModel: null,
          triageTimeoutMinutes: 15,
          triageLabels: [],
        },
        chats: [SHARED_CHAT_ROW],
      },
    }),
  );
  await page.route(new RegExp(`/api/coder/projects/${SHARED_ID}/status$`), (route) =>
    route.fulfill({
      json: {
        checkout: { branch: BRANCH, upstream: "", ahead: 1, behind: 0, changes: 1 },
        commits: SESSION_STATUS.commits,
        pullRequests: [],
        ports: [],
        setup: { script: null, ranAt: null },
      },
    }),
  );
  await page.route(new RegExp(`/api/coder/projects/${SHARED_DOCS_ID}$`), (route) =>
    route.fulfill({
      json: {
        project: {
          ...SHARED_DOCS_PROJECT,
          originUrl: null,
          envFiles: [],
          setupScript: null,
          toolConfig: {},
          triageEnabled: false,
          triageModel: null,
          triageTimeoutMinutes: 15,
          triageLabels: [],
        },
        chats: [],
      },
    }),
  );
  await page.route(/\/api\/chat\/sessions\?projectId=[^&]+$/, (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const projectId = new URL(route.request().url()).searchParams.get("projectId");
    const isDocs = projectId === SHARED_DOCS_ID;
    return route.fulfill({
      json: {
        project: {
          id: projectId,
          name: isDocs ? SHARED_DOCS_PROJECT.name : SHARED_PROJECT.name,
          slug: isDocs ? SHARED_DOCS_PROJECT.slug : SHARED_PROJECT.slug,
          defaultBranch: "main",
        },
        archivedCount: 0,
        sessions: [
          {
            ...SHARED_CHAT_ROW,
            id: isDocs ? SHARED_DOCS_CHAT_ID : SHARED_CHAT_ID,
            title: isDocs ? "Notes check" : SHARED_CHAT_ROW.title,
            messageCount: 5,
            watcherCount: 0,
            subagentCount: 0,
            archived: false,
            canUnarchive: false,
            createdAt: NOW,
            updatedAt: NOW,
          },
        ],
      },
    });
  });

  // A shared chat's transcript, stream and coder status.
  await page.route(new RegExp(`/api/coder/sessions/${SHARED_CHAT_ID}/status`), (route) =>
    route.fulfill({ json: SESSION_STATUS }),
  );
  await page.route(new RegExp(`/api/coder/sessions/${SHARED_CHAT_ID}/pull-request$`), (route) =>
    route.fulfill({ json: { pullRequest: null } }),
  );
  await page.route(new RegExp(`/api/chat/sessions/${SHARED_CHAT_ID}$`), (route) =>
    route.fulfill({
      json: {
        session: {
          id: SHARED_CHAT_ID,
          toolConfig: {
            terminal: true,
            web: true,
            memory: true,
            settings: true,
            mcp: true,
            subagent: true,
          },
        },
      },
    }),
  );
  await page.route(new RegExp(`/api/chat/sessions/${SHARED_CHAT_ID}/messages$`), (route) =>
    route.fulfill({
      json: {
        session: {
          id: SHARED_CHAT_ID,
          title: SHARED_CHAT_ROW.title,
          temporary: false,
          archived: false,
          archivedReadOnly: false,
          modelProvider: "anthropic",
          modelName: "claude-sonnet-4-5",
          defaultModel: { provider: "anthropic", name: "claude-sonnet-4-5" },
          thinkingLevel: "off",
          toolConfig: {
            terminal: true,
            web: true,
            memory: true,
            settings: true,
            mcp: true,
            subagent: true,
          },
          fileTarget: `project:${SHARED_ID}`,
          isOwner: false,
          canManage: false,
          isGenerating: false,
          isBuilding: false,
          queueHeld: false,
          activeTool: null,
          subagentOf: null,
        },
        messages: SHARED_MESSAGES,
        queuedMessages: [],
        hasEarlier: false,
      },
    }),
  );
  await page.route(new RegExp(`/api/chat/sessions/${SHARED_CHAT_ID}/stream$`), (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      body: streamBody(),
    }),
  );
  await page.route(new RegExp(`/api/chat/sessions/${SHARED_CHAT_ID}/seen$`), (route) =>
    route.fulfill({ status: 204 }),
  );
  await page.route(new RegExp(`/api/chat/sessions/${SHARED_CHAT_ID}/subagents$`), (route) =>
    route.fulfill({ json: { subagents: [] } }),
  );
  await page.route(new RegExp(`/api/chat/sessions/${SHARED_CHAT_ID}/automations$`), (route) =>
    route.fulfill({ json: { watchers: [] } }),
  );

  // The docs rail and the chat's file browser use the project-scoped target.
  await page.route(/\/api\/files\/list\?/, (route) => {
    const url = new URL(route.request().url());
    const target = url.searchParams.get("target") ?? "user";
    const root = target.startsWith("project:") ? "/workspace/owner" : "/workspace/me";
    const dir = url.searchParams.get("path") ?? `${root}/projects/launch-notes`;
    return route.fulfill({
      json: {
        target: {
          id: target,
          label: "project",
          root,
          capabilities: {
            upload: true,
            createFile: true,
            createDirectory: true,
            rename: true,
            remove: true,
          },
        },
        path: dir,
        entries:
          target.includes(SHARED_DOCS_ID) || dir.endsWith("/launch-notes")
            ? [
                {
                  name: "launch-plan.md",
                  path: `${dir}/launch-plan.md`,
                  kind: "file",
                  size: 420,
                  modified: Date.parse(NOW),
                  writable: true,
                },
              ]
            : [],
        truncated: false,
      },
    });
  });
  await page.route(/\/api\/files\/create\?/, (route) =>
    route.fulfill({ json: { path: "projects/launch-notes/untitled.md" } }),
  );

  return state;
}

async function open(
  browser: Browser,
  route: string,
  viewport?: { width: number; height: number },
): Promise<{
  context: Awaited<ReturnType<typeof sessionContext>>;
  page: Page;
  state: CoworkMockState;
}> {
  const context = await sessionContext(browser, viewport ? { viewport } : {});
  const page = await context.newPage();
  const state = await mockCowork(page);
  await gotoAndSettle(page, route);
  return { context, page, state };
}

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.COWORK_SHOTS_DIR;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, `${name}.png`), fullPage: false });
}

test.describe("cowork", () => {
  test("the projects index shows a shared section with leave, without owner actions", async ({
    browser,
  }) => {
    const { context, page, state } = await open(browser, "/dashboard/coder");

    await expect(page.getByRole("heading", { name: "Shared" })).toBeVisible();
    const row = page.locator('[data-slot="project-row"]', { hasText: "Q4 launch" }).first();
    await expect(row).toBeVisible();
    await expect(row.getByText("shared by Mara Lind")).toBeVisible();
    // Shared rows are not reorderable.
    await expect(page.getByRole("button", { name: /Move Q4 launch/ })).toHaveCount(0);

    await shot(page, "projects-shared");

    await row.getByRole("button", { name: "Actions for Q4 launch" }).click();
    await expect(page.getByRole("menuitem", { name: "Leave project" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Project settings" })).toHaveCount(0);
    await expect(page.getByRole("menuitem", { name: "Delete project" })).toHaveCount(0);

    await page.getByRole("menuitem", { name: "Leave project" }).click();
    await expect(page.getByRole("heading", { name: "Leave Q4 launch?" })).toBeVisible();
    state.sharedVisible = false;
    await page.getByRole("button", { name: "Leave project" }).last().click();

    await expect
      .poll(() => state.requests.find((url) => url.startsWith("leave:")) ?? "")
      .toContain(`/api/coder/projects/${SHARED_ID}/members/`);
    await expect(row).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Shared" })).toHaveCount(0);

    await context.close();
  });

  test("the owner manages members from the project settings sheet", async ({ browser }) => {
    const { context, page } = await open(browser, "/dashboard/coder");

    const row = page.locator('[data-slot="project-row"]', { hasText: "Release checklist" }).first();
    await row.getByRole("button", { name: "Actions for Release checklist" }).click();
    await page.getByRole("menuitem", { name: "Project settings" }).click();
    await expect(page.getByRole("heading", { name: "Project settings" })).toBeVisible();

    await page.getByRole("tab", { name: "Members" }).click();
    await expect(page.getByText("Theo Park")).toBeVisible();
    await expect(page.locator('[data-slot="project-member-row"]').first()).toContainText("owner");

    const warning = page.getByText(/Anyone you add can open this project's chats/);
    await expect(warning).toBeVisible();
    await expect(warning).toContainText("Terminal");
    await expect(warning).toContainText("Subagents");

    const input = page.getByLabel("Add a member");
    await input.fill("nobody@saale.local");
    await page.getByRole("button", { name: "Add member" }).click();
    await expect(
      page.getByRole("tabpanel", { name: "Members" }).getByText("No account found"),
    ).toBeVisible();

    const members = page.locator('[data-slot="project-members"]');
    await input.fill("mara");
    await page.getByRole("button", { name: "Add member" }).click();
    await expect(members.getByText("Mara Lind")).toBeVisible();
    await expect(page.getByText("Added Mara Lind")).toBeVisible();

    await shot(page, "settings-members");

    await page.getByRole("button", { name: "Remove Mara Lind" }).click();
    await expect(page.getByRole("heading", { name: "Remove Mara Lind?" })).toBeVisible();
    await page.getByRole("button", { name: "Remove member" }).click();
    await expect(members.getByText("Mara Lind")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Remove Theo Park" })).toBeVisible();

    await context.close();
  });

  test("a shared chat attributes senders, shows teammate avatars and typing", async ({
    browser,
  }) => {
    const { context, page, state } = await open(
      browser,
      `/dashboard/coder/${SHARED_ID}/${SHARED_CHAT_ID}`,
      { width: 1440, height: 900 },
    );

    // The chat list row carries the people who posted in it.
    const row = page.locator('[data-slot="session-row"]').first();
    await expect(row.getByLabel("Posted in this chat: Mara Lind, Theo Park")).toBeVisible();
    // A member can pin the chat for their own list, with no owner-only actions.
    const actions = row.getByRole("button", { name: /Actions for Plan the migration/ });
    await expect(actions).toBeVisible();
    await actions.click();
    await expect(page.getByRole("menuitem", { name: "Unpin chat" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Delete chat" })).toHaveCount(0);
    await expect(page.getByRole("menuitem", { name: "Archive chat" })).toHaveCount(0);
    await expect(page.getByRole("menuitem", { name: "Select chat" })).toHaveCount(0);
    await page.keyboard.press("Escape");

    // Another account's message reads as theirs: name, avatar, left-aligned.
    await expect(page.getByText("Mara Lind").first()).toBeVisible();
    await expect(page.getByText("moved the auth route")).toBeVisible();
    await expect(page.getByText("Added the expiry test in ")).toBeVisible();
    await expect(page.getByText("Theo Park").first()).toBeVisible();

    // The open chat is where a teammate's typing shows, over its live stream.
    await expect(page.getByText("Theo Park is typing...")).toBeVisible();

    // The model picker asks for the models of the account the chat runs on.
    await expect
      .poll(() => state.requests.find((url) => url.includes("/api/providers/models")) ?? "")
      .toContain(`sessionId=${SHARED_CHAT_ID}`);

    // A member has no owner-only share control.
    await expect(page.getByRole("button", { name: "Share this chat" })).toHaveCount(0);

    await shot(page, "shared-chat");

    // The Files tab browses through the shared project's target.
    await page.getByRole("tab", { name: "Files" }).click();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            performance
              .getEntriesByType("resource")
              .map((entry) => entry.name)
              .find((url) => url.includes("/api/files/list")) ?? "",
        ),
      )
      .toContain(`target=project%3A${SHARED_ID}`);

    await context.close();
  });

  test("a shared documents project browses and creates files in the project target", async ({
    browser,
  }) => {
    const { context, page, state } = await open(browser, `/dashboard/coder/${SHARED_DOCS_ID}`);

    await expect(page.getByText("Launch notes").first()).toBeVisible();
    await expect(page.getByRole("button", { name: /^launch-plan\.md/ })).toBeVisible();

    await page.getByRole("button", { name: "New document" }).click();
    await expect(page.getByRole("heading", { name: "New document" })).toBeVisible();
    await page.getByRole("button", { name: "Create" }).click();

    await expect
      .poll(() => state.requests.filter((url) => url.includes("/api/files/create")).at(-1) ?? "")
      .toContain(`target=project%3A${SHARED_DOCS_ID}`);

    await context.close();
  });

  test("the shared rows fit a 320px phone without horizontal overflow", async ({ browser }) => {
    const widths = [
      { width: 320, height: 667 },
      { width: 375, height: 667 },
    ];
    for (const viewport of widths) {
      const projects = await open(browser, "/dashboard/coder", viewport);
      try {
        const indexOverflow = await projects.page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          bodyScroll: document.body.scrollHeight > window.innerHeight + 1,
        }));
        expect(indexOverflow.scrollWidth).toBeLessThanOrEqual(indexOverflow.innerWidth);
        expect(indexOverflow.bodyScroll).toBe(false);
      } finally {
        await projects.context.close();
      }

      const chat = await open(browser, `/dashboard/coder/${SHARED_ID}/${SHARED_CHAT_ID}`, viewport);
      try {
        const chatOverflow = await chat.page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          bodyScroll: document.body.scrollHeight > window.innerHeight + 1,
        }));
        expect(chatOverflow.scrollWidth).toBeLessThanOrEqual(chatOverflow.innerWidth);
        expect(chatOverflow.bodyScroll).toBe(false);

        // The chat list is a sheet on a phone. Its shared row carries the
        // participants' avatars and has to fit here too.
        const listTrigger = chat.page.getByRole("button", { name: "Open chat list" });
        if (await listTrigger.isVisible()) {
          await listTrigger.click();
          const row = chat.page.locator('[data-slot="session-row"]:visible').first();
          await expect(row.getByLabel("Posted in this chat: Mara Lind, Theo Park")).toBeVisible();
          const listOverflow = await chat.page.evaluate(() => ({
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
          }));
          expect(listOverflow.scrollWidth).toBeLessThanOrEqual(listOverflow.innerWidth);
        }
      } finally {
        await chat.context.close();
      }
    }
  });
});
