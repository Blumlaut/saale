import type { Browser, BrowserContextOptions, Page } from "@playwright/test";

import { subagentFixtures } from "./subagent-mocks";
import { gotoAndSettle, sessionContext } from "./utils";

export const PROJECT_ID = "e2e-project";
export const CHAT_ID = "e2e-coder-chat";
export const WORKTREE = "worktrees/e2e-project/c-1a2b3c4d";
export const BRANCH = "wt/c-1a2b3c4d-with-a-name-long-enough-to-need-wrapping";
export const NOW = "2026-01-01T09:00:00.000Z";

/**
 * A code project answered from fixed fixtures.
 *
 * The coder pages need a sandbox container with git and a model provider, which
 * the guardrail run does not have, so the specs that read those pages stub the
 * API and share this stub. Everything here is exported: the specs ask for a
 * conversation id, a branch, or the whole mock, and the numbers stay in one
 * place.
 */

export const PROJECT = {
  id: PROJECT_ID,
  name: "e2e-project-with-a-long-name",
  slug: "e2e-project-with-a-long-name",
  repoPath: "projects/e2e-project-with-a-long-name",
  defaultBranch: "main",
  originUrl: null,
};

export const FOLDED_CHAT = {
  id: "e2e-folded-chat",
  title: "The chat the landing page lists under its project",
  lastActivityAt: NOW,
  pinned: false,
  isGenerating: false,
  origin: "user",
  worktree: { path: WORKTREE, branch: BRANCH, status: "active" },
  pullRequest: {
    number: 128,
    state: "OPEN",
    draft: false,
    url: "https://github.com/acme/one/pull/128",
    checkedAt: NOW,
  },
};

export const CHAT = {
  id: CHAT_ID,
  title: "A coder chat with a long title that has to wrap instead of widening the row",
  lastActivityAt: NOW,
  isGenerating: false,
  worktree: { path: WORKTREE, branch: BRANCH, status: "active" },
};

/** The project's chat list reads the chat endpoint, so a row has its own shape. */
export const CHAT_SESSION = {
  id: CHAT_ID,
  title: CHAT.title,
  temporary: false,
  pinned: false,
  messageCount: 0,
  watcherCount: 0,
  isGenerating: false,
  origin: "user",
  worktree: { branch: BRANCH },
  createdAt: NOW,
  updatedAt: NOW,
  lastActivityAt: NOW,
};

export const STATUS = {
  worktree: { path: WORKTREE, branch: BRANCH, baseSha: "0".repeat(40), mode: "worktree" },
  project: { id: PROJECT_ID, name: PROJECT.name, slug: PROJECT.slug },
  branch: BRANCH,
  head: "1".repeat(40),
  upstream: "",
  ahead: 2,
  behind: 0,
  changes: [
    {
      path: "src/components/a-very-long-file-name-that-cannot-wrap-inside-a-narrow-panel.tsx",
      originalPath: null,
      added: 12,
      deleted: 3,
      staged: true,
      unstaged: false,
      untracked: false,
      conflicted: false,
    },
    {
      path: "notes.md",
      originalPath: null,
      added: 4,
      deleted: 0,
      staged: false,
      unstaged: true,
      untracked: false,
      conflicted: false,
    },
  ],
  // The panel renders a run button per script; the field is required.
  scripts: [{ name: "test", command: "npm test", runCommand: "npm test" }],
  remotes: [{ name: "origin", url: "git@github.com:acme/e2e-project.git" }],
  stashes: 0,
  commitsTruncated: false,
  commits: [
    {
      sha: "abcdef1234567890",
      shortSha: "abcdef1",
      subject: "add the coder panel with a subject long enough to need two lines here",
      date: NOW,
      author: "e2e",
      refs: [],
      pushed: false,
    },
  ],
};

export const PREVIEW_URL = `https://3c21cf2806-5173-0123456789abcdef.preview.e2e.test`;

const PORTS = {
  enabled: true,
  domain: "preview.e2e.test",
  ports: [
    {
      port: 5173,
      address: "0.0.0.0",
      loopback: false,
      pid: 120,
      command: "node /app/node_modules/.bin/vite --host 0.0.0.0",
      url: PREVIEW_URL,
    },
    {
      port: 8080,
      address: "127.0.0.1",
      loopback: true,
      pid: 121,
      command: "python3 -m http.server 8080",
      url: null,
    },
  ],
};

const SUBAGENTS = { subagents: subagentFixtures(PROJECT_ID, NOW) };

export const DIFF = [
  "diff --git a/src/a.ts b/src/a.ts",
  "index 0000000..1111111 100644",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,3 +1,3 @@",
  " unchanged",
  "-removed line",
  "+added line",
  "",
].join("\n");

/** What one test wants the panel to read differently from the shared fixtures. */
export interface CoderMockOptions {
  /** Fields to replace on the worktree status, e.g. an empty change list. */
  status?: Partial<typeof STATUS>;
}

/** Every coder route the panel reads, stubbed. */
export async function mockCoder(page: Page, options: CoderMockOptions = {}) {
  let chatTools: Record<string, boolean> = { web: true };
  await page.route(new RegExp(`/api/chat/sessions/${CHAT_ID}$`), (route) => {
    const request = route.request();
    if (request.method() === "GET") {
      return route.fulfill({ json: { session: { id: CHAT_ID, toolConfig: chatTools } } });
    }
    if (request.method() === "PATCH") {
      const body = request.postDataJSON() as { toolConfig?: Record<string, boolean> };
      chatTools = { ...chatTools, ...(body.toolConfig ?? {}) };
      return route.fulfill({ json: { session: { id: CHAT_ID, toolConfig: chatTools } } });
    }
    return route.fallback();
  });
  await page.route(/\/api\/settings$/, (route) =>
    route.fulfill({ json: { settings: { coderToolConfig: null } } }),
  );

  // The folded chat is a stub, so its conversation has to answer too.
  await page.route(new RegExp(`/api/chat/sessions/${FOLDED_CHAT.id}/messages$`), (route) =>
    route.fulfill({ json: { messages: [], session: { title: FOLDED_CHAT.title } } }),
  );

  await page.route(/\/api\/coder\/projects$/, (route) => {
    if (route.request().method() === "POST") {
      return route.fulfill({ status: 201, json: { project: PROJECT } });
    }
    return route.fulfill({
      json: {
        projects: [
          {
            id: PROJECT_ID,
            name: PROJECT.name,
            slug: PROJECT.slug,
            repoPath: PROJECT.repoPath,
            defaultBranch: "main",
            kind: "code",
            worktreeCount: 1,
            chatCount: 2,
            lastActivityAt: NOW,
            chats: [FOLDED_CHAT],
          },
        ],
      },
    });
  });

  // The project page asks for the project itself, and for what it is doing.
  await page.route(new RegExp(`/api/coder/projects/${PROJECT_ID}$`), (route) =>
    route.fulfill({
      json: {
        project: {
          id: PROJECT_ID,
          name: PROJECT.name,
          slug: PROJECT.slug,
          repoPath: PROJECT.repoPath,
          defaultBranch: "main",
          originUrl: null,
          envFiles: [],
          setupScript: null,
          toolConfig: {},
          kind: "code",
          chatMode: "worktree",
        },
        chats: [FOLDED_CHAT],
      },
    }),
  );

  await page.route(new RegExp(`/api/coder/projects/${PROJECT_ID}/status$`), (route) =>
    route.fulfill({
      json: {
        checkout: { branch: "main", upstream: "origin/main", ahead: 2, behind: 0, changes: 0 },
        commits: [
          {
            sha: "a".repeat(40),
            shortSha: "aaaaaaa1",
            subject: "One commit",
            author: "BL",
            date: NOW,
          },
        ],
        pullRequests: [],
        ports: [],
        setup: { script: null, ranAt: null },
      },
    }),
  );

  await page.route(/\/api\/chat\/sessions(\?projectId=[^&]*)?$/, (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    return route.fulfill({
      json: {
        project: {
          id: PROJECT_ID,
          name: PROJECT.name,
          slug: PROJECT.slug,
          defaultBranch: PROJECT.defaultBranch,
        },
        sessions: [CHAT_SESSION],
      },
    });
  });

  await page.route(/\/api\/chat\/sessions\/bulk$/, (route) => {
    const { ids } = JSON.parse(route.request().postData() ?? "{}") as { ids: string[] };
    return route.fulfill({ json: { deleted: ids, failed: [] } });
  });

  await page.route(new RegExp(`/api/coder/sessions/[^/]+/status(\\?|$)`), (route) =>
    route.fulfill({ json: { ...STATUS, ...options.status } }),
  );

  // The Agents tab, which reads the chat's children the way the sidebar does.
  await page.route(/\/api\/chat\/sessions\/[^/]+\/subagents$/, (route) =>
    route.fulfill({ json: SUBAGENTS }),
  );

  await page.route(new RegExp(`/api/coder/sessions/[^/]+/diff\\?`), (route) =>
    route.fulfill({ json: { diff: DIFF } }),
  );

  await page.route(/\/api\/chat\/sessions\/[^/]+\/messages/, (route) =>
    route.fulfill({ json: { messages: [] } }),
  );

  await page.route(/\/api\/chat\/sessions\/[^/]+\/stream/, (route) =>
    route.fulfill({ status: 200, contentType: "text/event-stream", body: "" }),
  );

  // The run stream answers with a command only once the panel has started one,
  // so mounting the terminal on an idle chat settles like the real thing.
  let terminalStarted = false;

  await page.route(new RegExp(`/api/coder/sessions/[^/]+/terminal/stream$`), (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      body: terminalStarted
        ? [
            `event: command\ndata: ${JSON.stringify({ type: "command", command: "npm test", startedAt: 0 })}\n\n`,
            `event: started\ndata: ${JSON.stringify({ type: "started", execId: "e2e-exec-1" })}\n\n`,
            `event: data\ndata: ${JSON.stringify({ type: "data", stream: "stdout", text: "2 passed\n" })}\n\n`,
            `event: exit\ndata: ${JSON.stringify({ type: "exit", exitCode: 0, timedOut: false, durationMs: 1500 })}\n\n`,
          ].join("")
        : "",
    }),
  );

  await page.route(new RegExp(`/api/coder/sessions/[^/]+/terminal$`), (route) => {
    terminalStarted = true;
    return route.fulfill({
      json: {
        run: {
          command: "npm test",
          startedAt: 0,
          status: "starting",
          execId: null,
          exitCode: null,
          error: null,
        },
      },
    });
  });

  await page.route(new RegExp(`/api/coder/sessions/[^/]+/terminal/input$`), (route) =>
    route.fulfill({ json: { written: 4 } }),
  );

  await page.route(new RegExp(`/api/coder/sessions/[^/]+/ports$`), (route) =>
    route.fulfill({ json: PORTS }),
  );

  await page.route(new RegExp(`/api/coder/sessions/[^/]+/ports/\\d+/kill$`), (route) =>
    route.fulfill({ json: { port: 5173, killed: true } }),
  );

  await page.route(/\/api\/files\/raw/, (route) =>
    route.fulfill({ body: "# e2e readme\n", contentType: "text/plain" }),
  );

  await page.route(/\/api\/files\/list/, (route) =>
    route.fulfill({
      json: {
        target: { root: `/workspaces/user-e2e/${WORKTREE}`, capabilities: {} },
        path: `/workspaces/user-e2e/${WORKTREE}`,
        entries: [
          {
            name: "README.md",
            path: `/workspaces/user-e2e/${WORKTREE}/README.md`,
            kind: "file",
            size: 128,
            modified: Date.parse(NOW),
            writable: true,
          },
        ],
        truncated: false,
      },
    }),
  );
}

/** A coder page with the API stubbed, on the route this test measures. */
export async function openCoder(
  browser: Browser,
  path: string,
  options: CoderMockOptions = {},
  contextOptions: BrowserContextOptions = {},
) {
  const context = await sessionContext(browser, contextOptions);
  const page = await context.newPage();
  await mockCoder(page, options);
  await gotoAndSettle(page, path);
  return { context, page };
}
