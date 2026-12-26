import type { Page } from "@playwright/test";

/**
 * A documents project answered from a fixed folder.
 *
 * Two specs read it: the one about the pages a documents project shows, and the
 * phone-width sweep, which needs the same project to measure. The endpoints are
 * stubbed because what they check is the layout.
 */

export const DOCS_PROJECT_ID = "e2e-docs-project";
export const DOCS_CHAT_ID = "e2e-docs-chat";
export const DOCS_WORKSPACE = "/w/e2e-user";

const PROJECT_ID = DOCS_PROJECT_ID;
const CHAT_ID = DOCS_CHAT_ID;
const NEW_CHAT_ID = "e2e-docs-new-chat";
const REPO = "projects/e2e-docs";
const WORKSPACE = DOCS_WORKSPACE;
const ROOT = `${WORKSPACE}/projects/e2e-docs`;
const DOC = `${ROOT}/q3-review.md`;
const NOW = new Date().toISOString();

export const DOCS_PROJECT = {
  id: PROJECT_ID,
  name: "2026 quarterly reviews",
  slug: "e2e-docs",
  repoPath: REPO,
  defaultBranch: "main",
  originUrl: null,
  envFiles: [],
  setupScript: null,
  kind: "docs",
  chatMode: "repo",
};

const CHAT = { id: CHAT_ID, title: "Q3 numbers check", lastActivityAt: NOW };

export const DOCS_MARKDOWN = [
  "# Q3 2026 review",
  "",
  "Headcount closed Q3 at **418**, up 24 on Q2.",
].join("\n");

/** The stubbed endpoints a documents project reads. */
export async function mockDocsProject(page: Page): Promise<void> {
  await page.route(new RegExp(`/api/coder/projects/${PROJECT_ID}$`), (route) =>
    route.fulfill({ json: { project: DOCS_PROJECT, chats: [CHAT] } }),
  );

  await page.route(new RegExp(`/api/coder/projects/${PROJECT_ID}/status$`), (route) =>
    route.fulfill({
      json: {
        checkout: null,
        commits: [],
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
          name: DOCS_PROJECT.name,
          slug: DOCS_PROJECT.slug,
          defaultBranch: "main",
        },
        sessions: [
          {
            id: CHAT_ID,
            title: CHAT.title,
            temporary: false,
            pinned: false,
            messageCount: 1,
            watcherCount: 0,
            isGenerating: false,
            origin: "user",
            createdAt: NOW,
            updatedAt: NOW,
            lastActivityAt: NOW,
          },
        ],
      },
    });
  });

  // The chat's own state says what kind of project it belongs to.
  await page.route(new RegExp(`/api/coder/sessions/[^/]+/status(\\?|$)`), (route) =>
    route.fulfill({
      json: {
        deleting: false,
        worktree: { path: REPO, branch: "main", baseSha: "", mode: "repo" },
        project: {
          id: PROJECT_ID,
          name: DOCS_PROJECT.name,
          slug: DOCS_PROJECT.slug,
          kind: "docs",
          repoPath: REPO,
        },
        branch: "main",
        head: "",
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

  await page.route(/\/api\/coder\/sessions\/[^/]+\/ports$/, (route) =>
    route.fulfill({ json: { enabled: false, domain: null, ports: [] } }),
  );

  await page.route(/\/api\/chat\/sessions\/[^/]+\/messages/, (route) =>
    route.fulfill({ json: { messages: [], session: { title: CHAT.title } } }),
  );

  await page.route(/\/api\/chat\/sessions\/[^/]+$/, (route) => {
    const request = route.request();
    const id = decodeURIComponent(new URL(request.url()).pathname.split("/").pop() ?? "");
    if (request.method() === "GET") {
      return route.fulfill({ json: { session: { id, toolConfig: { web: true } } } });
    }
    if (request.method() === "PATCH") {
      return route.fulfill({ json: { session: { id } } });
    }
    return route.fallback();
  });

  await page.route(/\/api\/files\/list\?/, (route) =>
    route.fulfill({
      json: {
        target: {
          id: "user",
          label: "files",
          root: WORKSPACE,
          capabilities: {
            upload: true,
            createFile: true,
            createDirectory: true,
            rename: true,
            remove: true,
          },
        },
        path: ROOT,
        entries: [
          {
            name: "plans",
            path: `${ROOT}/plans`,
            kind: "directory",
            size: 4096,
            modified: Date.now(),
            writable: true,
          },
          {
            name: "q3-review.md",
            path: DOC,
            kind: "file",
            size: 850,
            modified: Date.now(),
            writable: true,
          },
          {
            name: "q2-review.md",
            path: `${ROOT}/q2-review.md`,
            kind: "file",
            size: 620,
            modified: Date.now(),
            writable: true,
          },
        ],
        truncated: false,
      },
    }),
  );

  await page.route(/\/api\/files\/raw\?/, (route) =>
    route.fulfill({ status: 200, contentType: "text/markdown", body: DOCS_MARKDOWN }),
  );

  await page.route(/\/api\/chat\/sessions$/, (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    return route.fulfill({ json: { session: { id: NEW_CHAT_ID } } });
  });

  await page.route(/\/api\/settings$/, (route) =>
    route.fulfill({ json: { settings: { model: null, thinkingLevel: "off" } } }),
  );
}
