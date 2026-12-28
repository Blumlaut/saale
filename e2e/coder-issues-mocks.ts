import type { Page } from "@playwright/test";

/**
 * A code project whose remote is a public GitHub repository, answered from
 * fixed fixtures.
 *
 * The endpoints are stubbed because a real project needs a sandbox container
 * and a live forge; what the specs check is the rail, the pane, and where the
 * buttons send the user.
 */

export const GITHUB_PROJECT_ID = "e2e-github-project";
export const GITHUB_CHAT_ID = "e2e-github-chat";
export const GITHUB_NEW_CHAT_ID = "e2e-github-new-chat";
export const GITHUB_WORKTREE = "worktrees/saale-github/c-1a2b3c4d";
const NOW = "2026-01-01T09:00:00.000Z";

export const GITHUB_REPO = {
  owner: "acme",
  name: "saale",
  url: "https://github.com/acme/saale",
};

export const GITHUB_PROJECT = {
  id: GITHUB_PROJECT_ID,
  name: "saale-github",
  slug: "saale-github",
  repoPath: "projects/saale-github",
  defaultBranch: "main",
  originUrl: "https://github.com/acme/saale.git",
  envFiles: [],
  setupScript: null,
  toolConfig: {},
  kind: "code",
  chatMode: "worktree",
  triageEnabled: true,
  triageModel: "anthropic:claude-sonnet-4",
  triageTimeoutMinutes: 15,
  triageLabels: [],
};

/**
 * One project chat as the rail's sessions endpoint answers it.
 *
 * A project chat sits in a checkout, so archiving it removes that checkout and
 * `canUnarchive` stays false: it never comes back out of the archive.
 */
export function githubChat(
  id: string,
  title: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    title,
    temporary: false,
    pinned: false,
    messageCount: 1,
    watcherCount: 0,
    isGenerating: false,
    unread: false,
    deleting: false,
    archiving: false,
    deleteError: null,
    deleteErrorCode: null,
    archiveError: null,
    archiveErrorCode: null,
    origin: "user",
    worktree: { branch: `wt/${id}` },
    subagentCount: 0,
    archived: false,
    canUnarchive: false,
    createdAt: NOW,
    updatedAt: NOW,
    lastActivityAt: NOW,
    ...extra,
  };
}

const FOLDED_CHAT = githubChat(GITHUB_CHAT_ID, "Fix uploads", {
  worktree: { path: GITHUB_WORKTREE, branch: "wt/fix-uploads", status: "active" },
  pullRequest: null,
});

const ISSUE = {
  number: 4,
  kind: "issue",
  title: "Uploads fail on a flaky connection",
  state: "open",
  draft: false,
  author: "ann",
  avatarUrl: null,
  labels: ["bug"],
  commentCount: 2,
  body: [
    "A dropped chunk is never retried.",
    "",
    "<details>",
    "<summary>Release notes</summary>",
    '<p>Sourced from <a href="https://github.com/acme/saale/releases">the release page</a>.</p>',
    "<ul><li>Retries are counted per chunk.</li></ul>",
    "</details>",
  ].join("\n"),
  updatedAt: NOW,
  url: "https://github.com/acme/saale/issues/4",
};

const PULL = {
  number: 9,
  kind: "pr",
  title: "Guard the upload session",
  state: "open",
  draft: false,
  author: "bob",
  avatarUrl: null,
  labels: [],
  commentCount: 0,
  body: "Fixes it.",
  updatedAt: NOW,
  url: "https://github.com/acme/saale/pull/9",
};

const TRIAGE_RESULT = {
  summary: "The upload client gives up after the first dropped chunk.",
  category: "bug",
  severity: "high",
  files: ["src/lib/uploads.ts"],
  approach: "Retry dropped chunks with backoff.",
};

const TRIAGE_DONE = {
  status: "done",
  result: TRIAGE_RESULT,
  error: null,
  model: "anthropic:claude-sonnet-4",
  sourceUpdatedAt: NOW,
};

const TRIAGE_PENDING = {
  status: "pending",
  result: null,
  error: null,
  model: "anthropic:claude-sonnet-4",
  sourceUpdatedAt: NOW,
};

const COMMENT = {
  id: "c1",
  author: "bob",
  avatarUrl: null,
  body: "Same on mobile data.",
  createdAt: NOW,
};

const COMMENT_TWO = {
  id: "c2",
  author: "charlie",
  avatarUrl: null,
  body: [
    "What I ran on the branch:",
    "",
    "- `pnpm install --frozen-lockfile` passes",
    "- `pnpm run check` passes",
    "",
    "<details>",
    "<summary>More detail</summary>",
    "<p>All green on the retry path.</p>",
    "</details>",
  ].join("\n"),
  createdAt: NOW,
};

export interface GithubProjectMockOptions {
  /** "done": the issue is already triaged; "off": auto-triage disabled; "none": enabled, not read yet. */
  triage?: "done" | "off" | "none";
  /** The project's auto-triage label filter. */
  triageLabels?: string[];
  /** The issue's own labels. */
  issueLabels?: string[];
  /** The project's chats the sessions endpoint answers. Defaults to one chat. */
  chats?: Array<Record<string, unknown>>;
  /** The chats the archive fold holds. */
  archivedChats?: Array<Record<string, unknown>>;
  /** The children a chat in the list folds under its row. */
  subagents?: Array<Record<string, unknown>>;
}

/** The stubbed endpoints a GitHub-backed code project reads. */
export async function mockGithubProject(
  page: Page,
  options: GithubProjectMockOptions = {},
): Promise<{
  messages: Array<{ content?: string }>;
  triagePosts: Array<Record<string, unknown>>;
  pins: Array<{ kind: "issue" | "pr"; number: number; title: string }>;
}> {
  const triageMode = options.triage ?? "done";
  const messages: Array<{ content?: string }> = [];
  const triagePosts: Array<Record<string, unknown>> = [];
  const pins: Array<{ kind: "issue" | "pr"; number: number; title: string }> = [];
  let liveChats = options.chats ?? [FOLDED_CHAT];
  let archivedChats = options.archivedChats ?? [];
  let triageStarted = false;

  const enabled = triageMode !== "off";
  const issue = { ...ISSUE, labels: options.issueLabels ?? ISSUE.labels };
  const triageLabels = options.triageLabels ?? [];
  const settings = enabled
    ? {
        triageEnabled: true,
        triageModel: GITHUB_PROJECT.triageModel,
        triageLabels,
      }
    : { triageEnabled: false, triageModel: null, triageLabels };
  const triageFor = (isPr: boolean) => {
    if (isPr) return null;
    if (triageStarted) return TRIAGE_PENDING;
    return triageMode === "done" ? TRIAGE_DONE : null;
  };

  await page.route(new RegExp(`/api/coder/projects/${GITHUB_PROJECT_ID}$`), (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    return route.fulfill({
      json: {
        project: { ...GITHUB_PROJECT, triageEnabled: enabled },
        chats: [FOLDED_CHAT],
      },
    });
  });

  await page.route(new RegExp(`/api/coder/projects/${GITHUB_PROJECT_ID}/status$`), (route) =>
    route.fulfill({
      json: {
        checkout: { branch: "main", upstream: "origin/main", ahead: 0, behind: 0, changes: 0 },
        commits: [],
        pullRequests: [],
        ports: [],
        setup: { script: null, ranAt: null },
      },
    }),
  );

  // The issue endpoints: list first, the per-number reads and writes after, so
  // the later routes win for the narrower paths.
  await page.route(new RegExp(`/api/coder/projects/${GITHUB_PROJECT_ID}/issues$`), (route) =>
    route.fulfill({
      json: {
        repo: GITHUB_REPO,
        threads: [
          { ...issue, triage: triageFor(false) },
          { ...PULL, triage: null },
        ],
        pins: [...pins],
        triage: settings,
        error: null,
      },
    }),
  );

  await page.route(
    new RegExp(`/api/coder/projects/${GITHUB_PROJECT_ID}/issues/(\\d+)\\?kind=`),
    (route) => {
      const isPr = route.request().url().includes("kind=pr");
      const base = isPr ? PULL : issue;
      return route.fulfill({
        json: {
          repo: GITHUB_REPO,
          thread: { ...base, comments: isPr ? [] : [COMMENT, COMMENT_TWO] },
          triage: triageFor(isPr),
          triageSettings: settings,
          error: null,
        },
      });
    },
  );

  await page.route(
    new RegExp(`/api/coder/projects/${GITHUB_PROJECT_ID}/issues/(\\d+)/pin$`),
    (route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      const number = Number(
        new RegExp(`/issues/(\\d+)/pin$`).exec(route.request().url())?.[1] ?? 0,
      );
      const body = route.request().postDataJSON() as {
        kind?: "issue" | "pr";
        pinned?: boolean;
      };
      const kind = body.kind === "pr" ? "pr" : "issue";
      const index = pins.findIndex((pin) => pin.kind === kind && pin.number === number);
      if (body.pinned && index < 0) {
        const thread = kind === "pr" ? PULL : issue;
        pins.unshift({ kind, number, title: thread.title });
      } else if (!body.pinned && index >= 0) {
        pins.splice(index, 1);
      }
      return route.fulfill({ json: { pins: [...pins] } });
    },
  );

  await page.route(
    new RegExp(`/api/coder/projects/${GITHUB_PROJECT_ID}/issues/(\\d+)/triage$`),
    (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      triagePosts.push(route.request().postDataJSON() as Record<string, unknown>);
      triageStarted = true;
      return route.fulfill({ json: { started: true } });
    },
  );

  await page.route(/\/api\/chat\/sessions(\?.*)?$/, (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname !== "/api/chat/sessions") return route.fallback();
    if (request.method() === "POST") {
      return route.fulfill({ json: { session: { id: GITHUB_NEW_CHAT_ID } } });
    }
    if (request.method() !== "GET") return route.fallback();
    if (url.searchParams.get("archived") === "1") {
      return route.fulfill({ json: { sessions: archivedChats } });
    }
    return route.fulfill({
      json: {
        project: {
          id: GITHUB_PROJECT_ID,
          name: GITHUB_PROJECT.name,
          slug: GITHUB_PROJECT.slug,
          defaultBranch: "main",
        },
        sessions: liveChats,
        archivedCount: archivedChats.length,
      },
    });
  });

  // Archiving a project chat removes its checkout, so it moves into the fold
  // and never comes back. The rail's fold reads the archive from the same rows.
  await page.route(/\/api\/chat\/sessions\/archive$/, (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const body = route.request().postDataJSON() as { ids: string[]; archived: boolean };
    for (const id of body.ids) {
      if (body.archived) {
        const row = liveChats.find((chat) => chat.id === id);
        if (row) {
          liveChats = liveChats.filter((chat) => chat.id !== id);
          archivedChats = [...archivedChats, { ...row, archived: true, worktree: null }];
        }
      } else {
        const row = archivedChats.find((chat) => chat.id === id);
        if (row) {
          archivedChats = archivedChats.filter((chat) => chat.id !== id);
          liveChats = [...liveChats, { ...row, archived: false }];
        }
      }
    }
    return route.fulfill({ json: { archived: body.ids, failed: [] } });
  });

  await page.route(/\/api\/chat\/sessions\/delete$/, (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const body = route.request().postDataJSON() as { ids: string[] };
    liveChats = liveChats.filter((chat) => !body.ids.includes(String(chat.id)));
    archivedChats = archivedChats.filter((chat) => !body.ids.includes(String(chat.id)));
    return route.fulfill({ json: { queued: body.ids, failed: [] } });
  });

  await page.route(/\/api\/chat\/sessions\/[^/]+$/, (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const id = decodeURIComponent(url.pathname.split("/").pop() ?? "");
    if (request.method() === "GET") {
      return route.fulfill({ json: { session: { id, toolConfig: { web: true } } } });
    }
    // Pinning rides on the chat's own PATCH; everything else on a row path is
    // another route's.
    if (request.method() !== "PATCH") return route.fallback();
    const body = request.postDataJSON() as {
      pinned?: boolean;
      toolConfig?: Record<string, boolean>;
    };
    liveChats = liveChats.map((chat) => (chat.id === id ? { ...chat, pinned: body.pinned } : chat));
    return route.fulfill({ json: { session: { id, pinned: body.pinned } } });
  });

  await page.route(new RegExp(`/api/chat/sessions/${GITHUB_NEW_CHAT_ID}/messages$`), (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON() as { content?: string };
      messages.push(body);
      return route.fulfill({
        json: {
          message: {
            id: "e2e-new-message",
            role: "user",
            content: body.content ?? "",
            createdAt: NOW,
          },
        },
      });
    }
    return route.fulfill({ json: { messages: [], session: { title: "New Chat" } } });
  });

  await page.route(new RegExp(`/api/chat/sessions/${GITHUB_NEW_CHAT_ID}/stream$`), (route) =>
    route.fulfill({ status: 200, contentType: "text/event-stream", body: "" }),
  );

  await page.route(new RegExp(`/api/coder/sessions/${GITHUB_NEW_CHAT_ID}/status(\\?|$)`), (route) =>
    route.fulfill({
      json: {
        deleting: false,
        worktree: {
          path: "worktrees/saale-github/c-new",
          branch: "wt/c-new",
          baseSha: "0".repeat(40),
          mode: "worktree",
        },
        project: {
          id: GITHUB_PROJECT_ID,
          name: GITHUB_PROJECT.name,
          slug: GITHUB_PROJECT.slug,
          kind: "code",
          repoPath: GITHUB_PROJECT.repoPath,
        },
        branch: "wt/c-new",
        head: "1".repeat(40),
        upstream: "",
        ahead: 0,
        behind: 0,
        changes: [],
        commits: [],
        commitsTruncated: false,
        remotes: [],
        stashes: 0,
        scripts: [],
        provisioning: null,
        setupFailure: null,
      },
    }),
  );

  await page.route(new RegExp(`/api/coder/sessions/${GITHUB_NEW_CHAT_ID}/ports$`), (route) =>
    route.fulfill({ json: { enabled: false, domain: null, ports: [] } }),
  );

  await page.route(/\/api\/chat\/sessions\/[^/]+\/subagents$/, (route) =>
    route.fulfill({ json: { subagents: options.subagents ?? [] } }),
  );

  await page.route(/\/api\/settings$/, (route) =>
    route.fulfill({ json: { settings: { model: null, thinkingLevel: "off" } } }),
  );

  return { messages, triagePosts, pins };
}
