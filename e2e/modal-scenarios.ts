import type { Page } from "@playwright/test";

import type { GithubAppSection, GithubStatus } from "@/lib/github/shared";
import type { GithubAppSummary } from "@/lib/github/app";

import { gotoAndSettle, DESKTOP_VIEWPORT } from "./utils";
import { settingsSection, type SettingsSectionId } from "@/lib/navigation/settings-nav";
import { WORKTREE_KEPT_CODE } from "@/lib/coder/force-delete";
import { FILES_NOTES, FILES_ROOT, mockFiles } from "./files-mocks";

/**
 * Registry of every overlay instance the app renders.
 *
 * `modal-overflow.spec.ts` opens each scenario at phone widths and asserts the
 * overlay contract (see `overlay-layout.ts`); `__tests__/overlay-coverage.test.ts`
 * fails when a component renders an overlay that has no entry here, so a new
 * modal cannot ship without being checked (or explicitly skipped with a reason).
 */

export interface ModalScenario {
  /** Test title, e.g. `settings · add memory`. */
  name: string;
  /** Route the overlay is opened from. */
  path: string;
  /** Component file(s) rendering the overlay  verified by the coverage test. */
  sources: string[];
  /**
   * Which primitive the overlay is. A popover is measured like a modal but is
   * not required to register, since menus and pickers open one on every page.
   */
  kind?: "modal" | "popover";
  /** Opens the overlay from a freshly loaded page. */
  open?: (page: Page) => Promise<void>;
  /** Stubs installed before navigation (fixtures the app can't create offline). */
  mock?: (page: Page) => Promise<void>;
  /** Documented reason this overlay can't be automated  the test is skipped. */
  skip?: string;
  /**
   * The viewport this overlay needs, when the phone widths cannot show it at
   * all. Replaces the default pair for this scenario.
   */
  viewport?: { name: string; width: number; height: number };
}

/** The release the footer could move to, as `/api/updates` reports it. */
const LATEST_RELEASE = {
  version: "2026.11.4",
  date: "2026-11-04",
  url: "https://github.com/saale-app/saale/releases/tag/2026.11.4",
  items: [
    {
      text: "add an arrow when a newer release is out, with the commands that update",
      commit: "a1b2c3d",
    },
  ],
};

/** One account, its inbox, and the conversation a phone opens from the list. */
const MAIL_ACCOUNT = { id: "acc-1", email: "phone@saale.local" };

const MAILBOXES_FIXTURE = {
  accounts: [
    {
      id: MAIL_ACCOUNT.id,
      email: MAIL_ACCOUNT.email,
      lastSyncedAt: null,
      lastSyncError: null,
      special: {
        inbox: "INBOX",
        drafts: "Drafts",
        sent: "Sent",
        archive: null,
        junk: null,
        trash: null,
      },
      folders: [{ path: "INBOX", name: "Inbox", depth: 0, total: 1, unread: 1, children: [] }],
      total: 1,
      unread: 1,
    },
  ],
  unified: [
    {
      role: "inbox",
      total: 1,
      unread: 1,
      members: [{ accountId: MAIL_ACCOUNT.id, path: "INBOX" }],
    },
  ],
  tags: [],
};

const MAIL_THREAD_FIXTURE = {
  key: "phone-thread@example.com",
  accountId: MAIL_ACCOUNT.id,
  folder: "INBOX",
  subject: "A conversation on a phone",
  participants: [{ name: "Ada Lovelace", email: "ada@example.com" }],
  messageCount: 1,
  unreadCount: 1,
  hasAttachments: false,
  isStarred: false,
  isDraft: false,
  snippet: "The body the reader opens.",
  lastMessageId: "msg-1",
  lastDate: "2026-02-03T10:00:00.000Z",
  tags: [],
};

const MAIL_MESSAGE_FIXTURE = {
  id: "msg-1",
  uid: "1",
  fromName: "Ada Lovelace",
  fromEmail: "ada@example.com",
  to: '["phone@saale.local"]',
  cc: null,
  subject: "A conversation on a phone",
  date: "2026-02-03T10:00:00.000Z",
  // The headers, as a sync leaves them: the body arrives when the reader asks.
  bodyPreview: null,
  bodyHtml: null,
  bodyText: null,
  isRead: false,
  isStarred: false,
  folder: "INBOX",
  tags: [],
  attachments: null,
  accountId: MAIL_ACCOUNT.id,
  isDraft: false,
};

/** A mailbox the reader can be drawn from without a mail server behind it. */
async function mockMailbox(page: Page) {
  await page.route(/\/api\/email\/mailboxes$/, (route) =>
    route.fulfill({ json: MAILBOXES_FIXTURE }),
  );
  await page.route(/\/api\/email\/threads\?/, (route) =>
    route.fulfill({ json: { threads: [MAIL_THREAD_FIXTURE], hasMore: false } }),
  );
  await page.route(/\/api\/email\/thread\?/, (route) =>
    route.fulfill({ json: { messages: [MAIL_MESSAGE_FIXTURE] } }),
  );
  await page.route(/\/api\/email\/accounts$/, (route) =>
    route.fulfill({ json: { accounts: [{ ...MAIL_ACCOUNT, enabled: true }] } }),
  );
  await page.route(/\/api\/contacts\/recent/, (route) =>
    route.fulfill({ json: { recipients: [] } }),
  );
  // The mail server's answer when the reader opens the message: the body, which
  // the row itself does not carry.
  await page.route(/\/api\/email\/messages\/[^/]+$/, (route) =>
    route.fulfill({
      json: { message: { ...MAIL_MESSAGE_FIXTURE, bodyText: "The body the reader opens." } },
    }),
  );
}

/**
 * The changelog the build ships, plus what the footer hears about a newer
 * release. Both are ours to stub: the real route asks GitHub.
 */
async function mockChangelog(page: Page, update: "none" | "available") {
  await page.route(/\/api\/updates$/, (route) =>
    route.fulfill({
      json:
        update === "available"
          ? { current: "2026.10.0", updateAvailable: true, latest: LATEST_RELEASE }
          : { current: "2026.10.0", updateAvailable: false, latest: null },
    }),
  );

  await page.route(/\/api\/changelog$/, (route) =>
    route.fulfill({
      json: {
        version: "2026.10.0",
        releases: [
          {
            version: "2026.10.0",
            date: "2026-10-31",
            items: [
              {
                text: "add a changelog the console can read, from the commits since the last tag",
                commit: "62a50fda",
              },
              { text: "pull the install files from main", commit: "a07e9227" },
            ],
          },
          { version: "2026.9.0", date: "2026-09-30", items: [] },
        ],
      },
    }),
  );
}

/**
 * Write a plugin's waiting dialog where `requestPluginUi` would.
 *
 * The chat polls `/api/plugin-ui/pending`, so the dialog shows up as it would
 * after a plugin called `ctx.ui.select`.
 */
async function seedPendingPluginDialog(page: Page): Promise<string> {
  await import("dotenv/config");
  const { Redis } = await import("ioredis");

  const me = (await (await page.request.get("/api/auth/get-session")).json()) as {
    user?: { id?: string };
  };
  const userId = me.user?.id;
  if (!userId) throw new Error("e2e: no signed-in user for the plugin dialog");

  const listed = (await (await page.request.get("/api/chat/sessions")).json()) as {
    sessions?: Array<{ id: string }>;
  };
  let sessionId = listed.sessions?.[0]?.id;
  if (!sessionId) {
    const created = await page.request.post("/api/chat/sessions", { data: {} });
    sessionId = ((await created.json()) as { session?: { id?: string } }).session?.id;
  }
  if (!sessionId) throw new Error("e2e: could not open a chat for the plugin dialog");

  const now = Date.now();
  const redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379");
  try {
    await redis.setex(
      `saale:plugin-ui:${sessionId}:e2e-plugin-dialog-${now}`,
      120,
      JSON.stringify({
        id: `e2e-plugin-dialog-${now}`,
        sessionId,
        userId,
        kind: "select",
        title: "Deploy saale@2026.10.26 to production?",
        message: "The release script wants to roll the deployment to all three replicas.",
        options: ["Deploy now", "Deploy to staging first", "Skip this release"],
        createdAt: now,
        expiresAt: now + 120_000,
      }),
    );
  } finally {
    await redis.quit();
  }

  return sessionId;
}

const MACHINE_DIALOG = "src/components/infra/machine-dialog.tsx";
const MACHINE_LIST = "src/components/infra/machine-list.tsx";
const NOTES_DIALOG = "src/components/infra/machine-notes-dialog.tsx";
const MEMORIES_TAB = "src/app/dashboard/settings/sections/memories-section.tsx";
const PROMPTS_TAB = "src/app/dashboard/settings/sections/prompts-section.tsx";
const PROMPT_DIALOG = "src/components/prompts/prompt-dialog.tsx";
const MCP_MANAGER = "src/components/mcp/mcp-server-manager.tsx";
const MCP_DIALOG = "src/components/mcp/mcp-server-dialog.tsx";
const SKILLS_PANEL = "src/components/skills/skills-panel.tsx";
const WATCHER_DIALOG = "src/components/jobs/watcher-dialog.tsx";
const SKILL_ADD_DIALOG = "src/components/skills/skill-add-dialog.tsx";
const PROVIDER_LOGIN_SHEET = "src/components/providers/provider-login-sheet.tsx";
const PROVIDER_ADD_SHEET = "src/components/providers/provider-add-sheet.tsx";
const MODEL_LIMITS_SHEET = "src/components/providers/model-limits-sheet.tsx";
const CODER_CREATE_DIALOG = "src/components/coder/project-create-dialog.tsx";
const PROVIDER_CONNECTIONS = "src/components/providers/provider-connections.tsx";
const SANDBOX_ENV_CARD = "src/components/integrations/sandbox-env-card.tsx";
const SHARED_MCP_SECTION = "src/components/admin/admin-settings/shared-mcp-section.tsx";
const SHARED_PROMPTS_SECTION = "src/components/admin/admin-settings/shared-prompts-section.tsx";
const CONFIRM_DIALOG = "src/components/shared/confirm-dialog.tsx";
const CHAT_SESSION_LIST = "src/components/chat/chat-session-list.tsx";
const CODER_PROJECTS_INDEX = "src/components/coder/projects-index.tsx";
const CODER_NEW_DOCUMENT = "src/components/coder/new-document-dialog.tsx";
const DELETE_CHAT_DIALOG = "src/components/coder/delete-chat-dialog.tsx";
const FORCE_DELETE_DIALOG = "src/components/shared/force-delete-dialog.tsx";
const CHAT_ERROR_DIALOG = "src/components/chat/chat-error-dialog.tsx";
const SUBAGENT_DELETE_DIALOG = "src/components/chat/subagent-delete-dialog.tsx";
const PROJECT_SETTINGS_SHEET = "src/components/coder/project-settings-sheet.tsx";
const SETTINGS = settingsSection("profile").href;
const MESSAGE_STATS = "src/components/chat/message-stats.tsx";

/** Realistic ED25519 public key  the content that used to widen the dialog. */
const SSH_PUBLIC_KEY =
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIL9lKcBGX0hVdN8nWmP4pQZaT7Rcj2sBvUyE1k6tZxQo saale@machine";

const NOW = "2026-01-01T09:00:00.000Z";

/** A valid 1×1 PNG  just enough for the lightbox to have a real image to show. */
const PNG_1X1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

const MEMORY_TITLE =
  "A very long memory title that must wrap instead of widening the dialog on small screens";
const MEMORY_CONTENT =
  "Long-form memory content used to exercise the memories dialogs at phone widths. ".repeat(6);
const PROMPT_CONTENT =
  "Review the staged changes. Focus on ${1:-correctness, security and error handling}.";
const NOTE_TITLE = "Deploy runbook with a very long descriptive title for the operator";
const NOTE_CONTENT =
  "1. Build the image\n2. Push to the registry\n3. Roll the deployment and watch the logs ".repeat(
    4,
  );

/** Locate the first *visible* match  the app renders a desktop and a mobile shell. */
function visible(page: Page, selector: string) {
  return page.locator(selector).filter({ visible: true }).first();
}

async function click(page: Page, selector: string) {
  const target = visible(page, selector);
  await target.waitFor({ state: "visible", timeout: 10_000 });
  await target.click();
}

/** Click the deepest visible element containing `text` (works for icon-only rows). */
async function clickText(page: Page, text: string) {
  const target = page.locator(`*:has-text(${JSON.stringify(text)}):visible`).last();
  await target.waitFor({ state: "visible", timeout: 10_000 });
  await target.click();
}

/** Settings sections are routes: open one directly, as a phone user would. */
async function openSettingsSection(page: Page, id: SettingsSectionId) {
  await gotoAndSettle(page, settingsSection(id).href);
}

/**
 * The e2e user has no endpoint of its own, and a per-model limit only exists
 * where Saale defines the models  so the list is stubbed with one.
 */
async function mockConfigurableModels(page: Page) {
  await mockProviderSignIn(page);
  await page.route(/\/api\/providers\/models(\?.*)?$/, (route) =>
    route.fulfill({
      json: {
        providers: [
          {
            id: "custom",
            name: "OpenAI-compatible",
            modelCount: 1,
            modelsConfigurable: true,
          },
        ],
        models: {
          custom: [
            {
              id: "qwen3.8-27b",
              name: "qwen3.8-27b",
              reasoning: true,
              vision: true,
              contextWindow: 131_072,
              maxOutputTokens: 8_192,
            },
          ],
        },
        totalModels: 1,
        disabledModels: [],
        endpointLimits: { custom: { contextWindow: null, maxOutputTokens: null } },
      },
    }),
  );
}

/**
 * Open the row action menu of a list card scoped by its text (the lists render
 * dropdown triggers per row, and the first one on the page belongs to another panel).
 *
 * A row that labels its actions is found by that label; not every row is a
 * hover card, so the wrapper class is the other way in.
 */
export async function openRowMenu(page: Page, rowText: string) {
  const labelled = page.getByRole("button", { name: `Actions for ${rowText}` });
  const hoverRow = page
    .locator("div.group")
    .filter({ has: page.locator('[data-slot="dropdown-menu-trigger"]') })
    .filter({ hasText: rowText })
    .last()
    .locator('[data-slot="dropdown-menu-trigger"]');
  await labelled.or(hoverRow).filter({ visible: true }).first().click();
}

/**
 * One stored identity provider, so the panel's rows and their overlays exist
 * without a real issuer behind them.
 */
async function mockSsoProviders(page: Page) {
  await page.route(/\/api\/admin\/sso$/, (route) =>
    route.request().method() === "GET"
      ? route.fulfill({
          json: {
            providers: [
              {
                id: "sso-1",
                providerId: "sso-abc12345",
                name: "Company SSO",
                enabled: true,
                issuer: "https://login.a-very-long-provider-hostname.example.com/tenant",
                clientId: "saale-console",
                scopes: ["openid", "profile", "email"],
                allowedDomains: ["example.com", "a-very-long-subdomain.example.com"],
                configured: true,
                hasClientSecret: true,
                discoveryUrl:
                  "https://login.a-very-long-provider-hostname.example.com/tenant/.well-known/openid-configuration",
                redirectUri: "https://saale.example.com/api/auth/callback/sso-abc12345",
                updatedAt: null,
                updatedByUserId: null,
              },
            ],
          },
        })
      : route.fallback(),
  );
}

/** The seeded machine list always has at least one row to act on. */
async function openMachineDialog(page: Page, selector: string) {
  await click(page, selector);
}

async function mockMachineCreate(page: Page) {
  await page.route(/\/api\/infra\/machines$/, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fulfill({
      status: 201,
      json: {
        machine: {
          id: "e2e-machine",
          name: "e2e-machine",
          host: "example.com",
          port: 22,
          username: "deploy",
          authMethod: "key",
          createdAt: NOW,
        },
        authorizedKeysEntry: SSH_PUBLIC_KEY,
      },
    });
  });
}

async function mockMachineNotes(page: Page) {
  await page.route(/\/api\/infra\/machines\/[^/]+\/notes(\?|$)/, (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    return route.fulfill({
      json: {
        notes: [
          {
            id: "e2e-note",
            machineId: "e2e-machine",
            title: NOTE_TITLE,
            content: NOTE_CONTENT,
            category: "runbook",
            createdAt: NOW,
            updatedAt: NOW,
          },
        ],
      },
    });
  });
}

/** One configured MCP server, with a URL and description long enough to matter on a phone. */
/**
 * A linked Telegram account and a fresh one-time code, so the link dialog can
 * be opened (and its unbreakable code rendered) without a live bot.
 */
async function mockTelegramLinked(page: Page) {
  await page.route(/\/api\/integrations\/telegram$/, async (route) => {
    const method = route.request().method();

    if (method === "GET") {
      return route.fulfill({
        json: {
          integration: {
            bot: { configured: true, enabled: true, username: "saale_bot" },
            link: {
              telegramUserId: "119075844",
              chatId: "119075844",
              displayName: "Test Operator",
              linkedAt: NOW,
            },
          },
        },
      });
    }

    if (method === "POST") {
      return route.fulfill({
        json: {
          code: "abcDEF123_-GHIJKL456_-mnopqr789_",
          deepLink: "https://t.me/saale_bot?start=abcDEF123_-GHIJKL456_-mnopqr789_",
          expiresAt: NOW,
          botUsername: "saale_bot",
        },
      });
    }

    return route.fallback();
  });
}

/**
 * A sign-in waiting on GitHub, so the dialog opens with a code that wraps the
 * box at a phone width and never needs a live device flow to render.
 */
async function mockGithubSignIn(page: Page) {
  // The card reads two sections: the app's, and the CLI's own login. The CLI is
  // the one waiting for a code here, which is what this scenario opens.
  //
  // Both are typed against the route's own shapes, so a field added to the answer
  // fails `tsc` here instead of crashing the card in this spec.
  const app: GithubAppSection = {
    configured: false,
    slug: null,
    name: null,
    permissions: null,
    authorized: null,
    installations: [],
    pending: null,
  };
  const idle: GithubStatus = { credential: null, pending: null, error: null };
  const pending: { app: GithubAppSection; cli: GithubStatus } = {
    app,
    cli: {
      credential: null,
      pending: { code: "1B47-ABE8", url: "https://github.com/login/device" },
      error: null,
    },
  };
  await page.route(/\/api\/integrations\/github$/, async (route) => {
    if (route.request().method() === "GET" || route.request().method() === "POST") {
      return route.fulfill({ json: pending });
    }
    return route.fulfill({ json: { app, cli: idle } });
  });
}

/**
 * The provider list and a sign-in in its most demanding state: a device code, an
 * authorization URL long enough to wrap, and a prompt waiting to be answered.
 */
async function mockProviderSignIn(page: Page) {
  await page.route(/\/api\/providers(\?|$)/, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    await route.fulfill({
      json: {
        providers: [],
        availableProviders: [
          {
            id: "opencode",
            name: "OpenCode Zen",
            baseUrl: null,
            methods: [{ type: "oauth", label: "Sign in with OpenCode", subscription: true }],
            modelCount: 80,
            modelsConfigurable: false,
            custom: false,
            configured: false,
            source: null,
            isGlobal: false,
          },
        ],
      },
    });
  });
  await page.route(/\/api\/providers\/login(\?|$)/, async (route) => {
    if (route.request().method() === "DELETE") return route.fulfill({ json: { success: true } });
    if (route.request().method() === "POST") return route.fulfill({ json: { id: "e2e-login" } });
    return route.fulfill({
      json: {
        state: {
          id: "e2e-login",
          providerId: "opencode",
          authType: "oauth",
          status: "pending",
          events: [
            {
              kind: "device_code",
              userCode: "WDJB-MJHT",
              verificationUri: "https://opencode.ai/auth/device",
              expiresInSeconds: 900,
            },
            {
              kind: "auth_url",
              url: "https://opencode.ai/authorize?client_id=saale&response_type=code&redirect_uri=https%3A%2F%2Fopencode.ai%2Fcallback&code_challenge=averylongchallengevaluethatkeepsgoingandgoingandgoing&state=abcdefghijklmnopqrstuvwxyz0123456789",
              instructions: "Complete sign-in in your browser.",
            },
          ],
          prompt: {
            kind: "manual_code",
            seq: 1,
            message: "Complete login in your browser, or paste the final redirect URL here:",
            placeholder:
              "http://127.0.0.1:1455/auth/callback?code=very-long-code-value&state=abcdef",
          },
          error: null,
          updatedAt: NOW,
        },
      },
    });
  });
}

/** Installed and shipped skills, as Settings → Skills lists them. */
async function mockSkills(page: Page) {
  await page.route(/\/api\/skills(\?|$)/, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    await route.fulfill({
      json: {
        skills: [
          {
            name: "sofa",
            description: "Ask, answer and vote on Stack Overflow for Agents.",
            path: "/w/e2e/.agents/skills/sofa/SKILL.md",
          },
          {
            name: "release-notes",
            description: "Write a changelog entry from the commits since the last tag.",
            path: "/w/e2e/.agents/skills/release-notes/SKILL.md",
          },
        ],
        builtinSkills: [
          {
            name: "visuals",
            description:
              "How to put a chart, plot or diagram in a chat message to present statistics and numbers.",
            path: "/app/skills/visuals/SKILL.md",
            builtin: true,
          },
        ],
      },
    });
  });
}

export async function mockMcpServers(page: Page) {
  // The tools step lists a server's own tools, so it needs a catalogue.
  await page.route(/\/api\/mcp\/servers\/[^/]+\/tools$/, (route) =>
    route.fulfill({
      json: {
        tools: [
          {
            name: "mcp__homeassistant__HassTurnOn",
            label: "HassTurnOn",
            description:
              "Turns on a device or entity in the house and reports the state it ended up in.",
          },
          { name: "mcp__homeassistant__HassTurnOff", label: "HassTurnOff", description: null },
        ],
      },
    }),
  );
  await page.route(/\/api\/mcp\/servers(\?|$)/, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    await route.fulfill({
      json: {
        servers: [
          {
            id: "e2e-mcp",
            name: "homeassistant",
            transport: "http",
            url: "https://homeassistant.local:8123/api/mcp",
            command: null,
            cwd: null,
            description: "Control the smart home",
            toolPolicy: "ask",
            enabled: true,
            // Chat-only, so the sheet and the list badge both show a scope.
            chatEnabled: true,
            coderEnabled: false,
            hasToken: true,
            hasOAuth: false,
            shared: false,
            createdAt: NOW,
            updatedAt: NOW,
          },
          {
            // A command in the workspace: the row shows the command line, and
            // the sheet opens with the command fields instead of a URL.
            id: "e2e-mcp-files",
            envNames: ["GITHUB_PERSONAL_ACCESS_TOKEN", "REGION"],
            name: "workspace_files",
            transport: "stdio",
            url: null,
            command: "npx -y @modelcontextprotocol/server-filesystem .",
            cwd: "docs",
            description: "Read and write files in the workspace",
            toolPolicy: "allow",
            enabled: true,
            chatEnabled: true,
            coderEnabled: true,
            hasToken: false,
            hasOAuth: false,
            shared: false,
            createdAt: NOW,
            updatedAt: NOW,
          },
        ],
      },
    });
  });
}

async function mockMemories(page: Page) {
  await page.route(/\/api\/memories(\?|$)/, (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    return route.fulfill({
      json: {
        memories: [
          {
            id: "e2e-memory",
            title: MEMORY_TITLE,
            content: MEMORY_CONTENT,
            collection: "facts",
            tags: ["e2e", "layout"],
            createdAt: NOW,
            updatedAt: NOW,
          },
        ],
        total: 1,
      },
    });
  });
  await page.route(/\/api\/memories\/collections(\?|$)/, (route) =>
    route.fulfill({
      json: {
        collections: [{ name: "facts", count: 1, topTags: ["e2e"] }],
        total: 1,
      },
    }),
  );
}

/** A variable already set, so the row that removes it exists. */
async function mockSandboxEnv(page: Page) {
  await page.route(/\/api\/settings\/sandbox-env(\?|$)/, (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    return route.fulfill({ json: { names: ["GITHUB_PERSONAL_ACCESS_TOKEN"] } });
  });
}

/** A provider this account linked, so the row menu that unlinks it exists. */
async function mockLinkedProvider(page: Page) {
  await page.route(/\/api\/providers(\?|$)/, (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    return route.fulfill({
      json: {
        availableProviders: [
          {
            id: "anthropic",
            name: "Anthropic",
            baseUrl: "https://api.anthropic.com",
            methods: [{ type: "api_key", label: "Anthropic API key", subscription: false }],
            modelCount: 3,
            modelsConfigurable: true,
            custom: false,
            configured: true,
            source: "stored",
            isGlobal: false,
          },
        ],
        providers: [],
      },
    });
  });
}

/** One server the instance shares, so the row that deletes it exists. */
async function mockSharedMcpServers(page: Page) {
  await page.route(/\/api\/admin\/shared-mcp-servers(\?|$)/, (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    return route.fulfill({
      json: {
        servers: [
          {
            id: "e2e-shared-mcp",
            name: "instance_knowledge",
            transport: "http",
            url: "https://knowledge.a-very-long-hostname.example.com/api/mcp",
            command: null,
            cwd: null,
            description: "Search the instance's own documentation",
            toolPolicy: "allow",
            enabled: true,
            chatEnabled: true,
            coderEnabled: true,
            hasToken: true,
            hasOAuth: false,
            shared: true,
            envNames: [],
            createdAt: NOW,
            updatedAt: NOW,
          },
        ],
      },
    });
  });
}

/** One prompt to edit and delete; its hint and description are the long parts. */
const PROMPT_ROW = {
  id: "e2e-prompt",
  name: "review",
  description:
    "Review the staged changes and name every behaviour the diff breaks before proposing a fix",
  argumentHint: "<path> [correctness, security and error handling]",
  scope: "coder",
  content: PROMPT_CONTENT,
  updatedAt: NOW,
};

async function mockPrompts(page: Page) {
  await page.route(/\/api\/prompts(\?|$)/, (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    return route.fulfill({ json: { prompts: [PROMPT_ROW] } });
  });
}

/** The instance's shared prompts, for the admin page that writes them. */
async function mockSharedPrompts(page: Page) {
  await page.route(/\/api\/admin\/shared-prompts(\?|$)/, (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    return route.fulfill({ json: { prompts: [PROMPT_ROW] } });
  });
}

async function mockContacts(page: Page) {
  await page.route(/\/api\/contacts(\?|$)/, (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    return route.fulfill({
      json: {
        contacts: [
          {
            id: "e2e-contact",
            name: "An extremely long contact display name to exercise truncation",
            email: "averyveryverylonglocalpart@an-example-domain-that-keeps-going.co.uk",
            company: "Example Corp",
            notes: null,
            lastSentAt: NOW,
          },
        ],
      },
    });
  });
  await page.route(/\/api\/contacts\/recent(\?|$)/, (route) =>
    route.fulfill({ json: { recipients: [] } }),
  );
}

/** Open the automation dialog and wait for its first step. */
async function openAutomationDialog(page: Page) {
  await click(page, 'button:has-text("New automation")');
  await visible(page, "#watcher-name").waitFor({ state: "visible", timeout: 10_000 });
}

/** The dialog's own Next: a production build has no other one. */
async function nextAutomationStep(page: Page) {
  await click(page, '[data-slot="dialog-footer"] button:has-text("Next")');
}

async function mockWatchers(page: Page) {
  await page.route(/\/api\/automations(\?|$)/, async (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({ json: { watchers: [] } });
    }

    // A test run of the draft script: the long value is what used to widen the
    // overlay.
    return route.fulfill({
      json: {
        outcome: {
          status: "fired",
          value: {
            count: 3,
            subjects: [
              "Invoice 2026-0001 for the quarterly infrastructure renewal",
              "An unusually long subject line that must wrap rather than widen the dialog",
            ],
          },
          output: "checked 3 folders\nnone were empty",
          durationMs: 412,
          callCount: 2,
        },
      },
    });
  });
}

async function mockCalendarSubscriptions(page: Page) {
  await page.route(/\/api\/calendar\/subscriptions(\?|$)/, (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    return route.fulfill({
      json: {
        subscriptions: [
          {
            id: "e2e-subscription",
            name: "Team holiday feed",
            url: "https://example.com/feeds/holidays.ics",
            calendarId: "e2e-calendar",
            calendarName: "Holidays",
            calendarColor: null,
            enabled: true,
            lastSyncedAt: NOW,
          },
        ],
      },
    });
  });
}

/** Chat fixtures are created through the real API; cached for the whole run. */
let chatSessionId: string | null = null;

async function ensureChatSession(page: Page): Promise<string> {
  if (chatSessionId) return chatSessionId;
  const res = await page.request.post("/api/chat/sessions", {
    data: { title: "Modal layout guardrail chat" },
  });
  const body = (await res.json()) as { session?: { id?: string } };
  if (!body.session?.id) throw new Error(`failed to create chat session: ${res.status()}`);
  chatSessionId = body.session.id;
  return chatSessionId;
}

async function gotoChatSession(page: Page, sessionId: string) {
  await gotoAndSettle(page, `/dashboard/chat/${sessionId}`);
}

/**
 * One saved answer carrying the stats a real run writes, so the message card
 * has numbers to lay out  a model run is not part of a layout check.
 */
async function mockMessageStats(page: Page): Promise<void> {
  const createdAt = "2026-11-02T14:32:00.000Z";
  await page.route(/\/api\/chat\/sessions\/[^/]+\/messages(\?|$)/, (route) =>
    route.fulfill({
      json: {
        messages: [
          {
            id: "e2e-stats-user",
            role: "user",
            content: "How much does one of these answers cost me?",
            thinking: null,
            toolCalls: null,
            parentMessageId: null,
            createdAt,
            attachments: [],
          },
          {
            id: "e2e-stats-assistant",
            role: "assistant",
            content:
              "About three cents a reply, and most of it is the re-sent history rather than the new text.",
            thinking: null,
            toolCalls: null,
            parentMessageId: null,
            createdAt,
            attachments: [],
            stats: {
              model: {
                provider: "anthropic",
                name: "claude-sonnet-4.5",
                responseModel: null,
              },
              tokens: { input: 8412, output: 1204, cacheRead: 41200, cacheWrite: 0 },
              cost: 0.0312,
              costFromProvider: true,
              context: {
                tokens: 120000,
                window: 200000,
                parts: {
                  systemPrompt: 12400,
                  toolResults: 68900,
                  userMessages: 9100,
                  responses: 29600,
                },
              },
            },
          },
        ],
      },
    }),
  );
}

/** The chat a stopped delete reports on, long enough to need wrapping. */
const DELETE_ERROR_TITLE = "A chat whose checkout still held uncommitted work";

/** One chat the list reports a failed delete for, so it wears the mark. */
async function mockChatDeleteError(page: Page): Promise<void> {
  await page.route(/\/api\/chat\/sessions$/, (route) =>
    route.fulfill({
      json: {
        project: null,
        sessions: [
          {
            id: "e2e-delete-failed",
            title: DELETE_ERROR_TITLE,
            temporary: false,
            pinned: false,
            messageCount: 2,
            watcherCount: 0,
            isGenerating: false,
            deleting: false,
            deleteError:
              "The checkout at /w/3f2a91c0 had uncommitted work, so it was kept and the chat was not removed.",
            deleteErrorCode: WORKTREE_KEPT_CODE,
            origin: "user",
            worktree: { branch: "wt/c-3f2a91c0-remove-the-old-token-refresh-path" },
            createdAt: NOW,
            updatedAt: NOW,
            lastActivityAt: NOW,
          },
        ],
      },
    }),
  );
}

/** The chat a stopped archive reports on, long enough to need wrapping. */
const ARCHIVE_ERROR_TITLE = "A chat whose checkout still held work nobody else had";

/** One chat the list reports a stopped archive for, so it wears the mark. */
async function mockChatArchiveError(page: Page): Promise<void> {
  await page.route(/\/api\/chat\/sessions$/, (route) =>
    route.fulfill({
      json: {
        project: null,
        sessions: [
          {
            id: "e2e-archive-failed",
            title: ARCHIVE_ERROR_TITLE,
            temporary: false,
            pinned: false,
            messageCount: 2,
            watcherCount: 0,
            isGenerating: false,
            deleting: false,
            archiving: false,
            archiveError:
              "The branch wt/c-3f2a91c0-remove-the-old-token-refresh-path has work that has not been pushed yet, so the archive stopped.",
            archiveErrorCode: WORKTREE_KEPT_CODE,
            origin: "user",
            worktree: { branch: "wt/c-3f2a91c0-remove-the-old-token-refresh-path" },
            createdAt: NOW,
            updatedAt: NOW,
            lastActivityAt: NOW,
          },
        ],
      },
    }),
  );
}

/** The chat a subagent confirmation belongs to, long enough to need wrapping. */
const SUBAGENT_PARENT_TITLE = "A chat whose subagents worked in its own checkout";

/** One chat with two children, so its row menu can remove them together. */
async function mockSubagentFold(page: Page): Promise<void> {
  await page.route(/\/api\/chat\/sessions$/, (route) =>
    route.fulfill({
      json: {
        project: null,
        sessions: [
          {
            id: "e2e-subagent-parent",
            title: SUBAGENT_PARENT_TITLE,
            temporary: false,
            pinned: false,
            messageCount: 6,
            watcherCount: 0,
            subagentCount: 2,
            isGenerating: false,
            origin: "user",
            createdAt: NOW,
            updatedAt: NOW,
            lastActivityAt: NOW,
          },
        ],
      },
    }),
  );
  await page.route(/\/api\/chat\/sessions\/e2e-subagent-parent\/subagents$/, (route) =>
    route.fulfill({
      json: {
        subagents: ["Check the lock order", "Run the test suite"].map((title, index) => ({
          id: `e2e-subagent-${index}`,
          name: index === 0 ? "Swift Otter" : "Clever Bison",
          title,
          role: index === 0 ? "scout" : "worker",
          roleLabel: index === 0 ? "Scout" : "Worker",
          status: "idle",
          activeToolName: null,
          messageCount: 3,
          lastActivityAt: NOW,
          href: `/dashboard/chat/e2e-subagent-${index}`,
        })),
      },
    }),
  );
}

/** A project list and one project's chats, so the coder overlays have rows. */
async function mockCoderProjects(page: Page) {
  await page.route(/\/api\/settings$/, (route) =>
    route.fulfill({ json: { settings: { coderToolConfig: null } } }),
  );
  // The project's chat list reads the chat endpoint, filtered by project.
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
  await page.route(/\/api\/chat\/sessions\?projectId=[^&]+$/, (route) =>
    route.fulfill({
      json: {
        project: {
          id: "e2e-project",
          name: "e2e-project-with-a-long-name",
          slug: "e2e-project-with-a-long-name",
          defaultBranch: "main",
        },
        sessions: [
          {
            id: "e2e-coder-chat",
            title: "A coder chat with a long title that has to wrap instead of widen",
            temporary: false,
            pinned: false,
            messageCount: 3,
            watcherCount: 0,
            isGenerating: false,
            origin: "user",
            worktree: { branch: "wt/c-1a2b3c4d-with-an-unusually-long-branch-name" },
            createdAt: NOW,
            updatedAt: NOW,
            lastActivityAt: NOW,
          },
        ],
      },
    }),
  );

  await page.route(/\/api\/coder\/projects$/, (route) =>
    route.fulfill({
      json: {
        projects: [
          {
            id: "e2e-project",
            name: "e2e-project-with-a-long-name",
            slug: "e2e-project-with-a-long-name",
            repoPath: "projects/e2e-project-with-a-long-name",
            defaultBranch: "main",
            kind: "code",
            worktreeCount: 1,
            chatCount: 1,
            lastActivityAt: NOW,
            // The landing page lists a project's latest chats under it.
            chats: [
              {
                id: "e2e-coder-chat",
                title: "A coder chat with a long title that has to wrap instead of widen",
                lastActivityAt: NOW,
                pinned: false,
                isGenerating: false,
                worktree: {
                  path: "worktrees/e2e/c-1a2b3c4d",
                  branch: "wt/c-1a2b3c4d",
                  status: "active",
                },
              },
            ],
          },
        ],
      },
    }),
  );
  await page.route(/\/api\/coder\/projects\/e2e-project\/members$/, (route) =>
    route.fulfill({
      json: {
        owner: {
          id: "e2e-owner",
          name: "e2e-owner-with-a-long-display-name",
          username: "e2e-owner",
          image: null,
        },
        members: [
          {
            id: "e2e-member",
            name: "A member with a name long enough to wrap on a phone",
            username: "e2e-member",
            image: null,
          },
        ],
        toolCategories: [
          { key: "terminal", label: "Terminal" },
          { key: "web", label: "Web" },
          { key: "subagent", label: "Subagents" },
        ],
      },
    }),
  );
  await page.route(/\/api\/coder\/projects\/e2e-project$/, (route) =>
    route.fulfill({
      json: {
        project: {
          id: "e2e-project",
          name: "e2e-project-with-a-long-name",
          slug: "e2e-project-with-a-long-name",
          repoPath: "projects/e2e-project-with-a-long-name",
          defaultBranch: "main",
          originUrl: null,
          envFiles: [
            {
              path: "apps/a-very-long-app-directory-name-that-must-wrap/.env.local",
              content:
                "DATABASE_URL=postgresql://saale:a-very-long-password-that-has-to-wrap@localhost:5432/saale\n",
            },
          ],
          setupScript: "npm install && npm run db:generate -- --a-very-long-flag-that-has-to-wrap",
        },
        chats: [
          {
            id: "e2e-coder-chat",
            title: "A coder chat with a long title that has to wrap instead of widen",
            lastActivityAt: NOW,
            isGenerating: false,
            worktree: {
              path: "worktrees/e2e-project-with-a-long-name/c-1a2b3c4d",
              branch: "wt/c-1a2b3c4d-with-an-unusually-long-branch-name",
              status: "active",
            },
          },
        ],
      },
    }),
  );
}

/** The project's own server next to an account one, so the sheet's Tools tab lists only the first. */
async function mockProjectMcpServers(page: Page) {
  await mockCoderProjects(page);
  await page.route(/\/api\/mcp\/servers(\?|$)/, (route) =>
    route.fulfill({
      json: {
        servers: [
          {
            id: "e2e-mcp-project",
            name: "a-project-mcp-server-with-a-very-long-name",
            transport: "http",
            url: "https://project-mcp.example.com/api/mcp",
            command: null,
            cwd: null,
            description: "A server that belongs to this project and connects in its chats only",
            toolPolicy: "ask",
            enabled: true,
            chatEnabled: true,
            coderEnabled: false,
            hasToken: false,
            hasOAuth: false,
            shared: false,
            projectId: "e2e-project",
            projectName: "e2e-project-with-a-long-name",
            createdAt: NOW,
            updatedAt: NOW,
          },
          {
            id: "e2e-mcp-account",
            name: "homeassistant",
            transport: "http",
            url: "https://homeassistant.local:8123/api/mcp",
            command: null,
            cwd: null,
            description: "Control the smart home",
            toolPolicy: "ask",
            enabled: true,
            chatEnabled: true,
            coderEnabled: false,
            hasToken: false,
            hasOAuth: false,
            shared: false,
            createdAt: NOW,
            updatedAt: NOW,
          },
        ],
      },
    }),
  );
}

/**
 * A coder project whose chat is refused by the archive, as a checkout holding
 * work nothing else has is: the row's menu is what opens the second question.
 */
async function mockCoderArchiveRefusal(page: Page) {
  await mockCoderProjects(page);
  await page.route(/\/api\/chat\/sessions\/archive$/, (route) =>
    route.fulfill({
      json: {
        archived: [],
        failed: [
          {
            sessionId: "e2e-coder-chat",
            error:
              "The branch wt/c-1a2b3c4d-with-an-unusually-long-branch-name has work that has not been pushed yet.",
            code: "worktree-kept",
          },
        ],
      },
    }),
  );
}

/** A documents project, and the folder listing its page reads. */
async function mockCoderDocsProject(page: Page) {
  const folder = "projects/e2e-quarterly-reviews";
  await page.route(/\/api\/coder\/projects$/, (route) =>
    route.fulfill({
      json: {
        projects: [
          {
            id: "e2e-docs",
            name: "e2e-quarterly-reviews",
            slug: "e2e-quarterly-reviews",
            repoPath: folder,
            defaultBranch: "main",
            kind: "docs",
            chatMode: "repo",
            worktreeCount: 0,
            chatCount: 0,
            lastActivityAt: NOW,
          },
        ],
      },
    }),
  );
  await page.route(/\/api\/coder\/projects\/e2e-docs$/, (route) =>
    route.fulfill({
      json: {
        project: {
          id: "e2e-docs",
          name: "e2e-quarterly-reviews",
          slug: "e2e-quarterly-reviews",
          repoPath: folder,
          defaultBranch: "main",
          originUrl: null,
          kind: "docs",
          chatMode: "repo",
        },
        chats: [],
      },
    }),
  );
  await page.route(/\/api\/files\/list/, (route) =>
    route.fulfill({
      json: {
        target: {
          id: "user",
          label: "files",
          root: FILES_ROOT,
          capabilities: { upload: true, createFile: true, createDirectory: true },
        },
        path: `${FILES_ROOT}/${folder}`,
        truncated: false,
        entries: [
          {
            name: "q3-review.md",
            path: `${FILES_ROOT}/${folder}/q3-review.md`,
            kind: "file",
            size: 850,
            modified: 1_791_904_714_445,
            writable: true,
          },
        ],
      },
    }),
  );
  await page.route(/\/api\/files\/create/, (route) =>
    route.fulfill({ json: { path: `${FILES_ROOT}/${folder}/untitled.md` } }),
  );
  await page.route(/\/api\/chat\/sessions\/[^/]+\/messages/, (route) =>
    route.fulfill({ json: { messages: [] } }),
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
  await page.route(/\/api\/chat\/sessions\/[^/]+\/stream/, (route) =>
    route.fulfill({ status: 200, contentType: "text/event-stream", body: "" }),
  );
  await page.route(/\/api\/coder\/sessions\/[^/]+\/ports$/, (route) =>
    route.fulfill({ json: { enabled: false, domain: null, ports: [] } }),
  );
}

/** A chat inside a documents project, so its panel has a page to open on. */
async function mockCoderDocsChat(page: Page) {
  await mockCoderDocsProject(page);
  await page.route(/\/api\/coder\/sessions\/[^/]+\/status(\?|$)/, (route) =>
    route.fulfill({
      json: {
        deleting: false,
        worktree: null,
        project: {
          id: "e2e-docs",
          name: "e2e-quarterly-reviews",
          slug: "e2e-quarterly-reviews",
          kind: "docs",
          repoPath: "projects/e2e-quarterly-reviews",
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
}

/** A chat inside a project, so the coder chat header's sheets have somewhere to open from. */
export async function mockCoderChat(page: Page) {
  await mockCoderProjects(page);
  await page.route(new RegExp(`/api/coder/sessions/[^/]+/status(\\?|$)`), (route) =>
    route.fulfill({
      json: {
        worktree: {
          path: "worktrees/e2e-project-with-a-long-name/c-1a2b3c4d",
          branch: "wt/c-1a2b3c4d",
          baseSha: "0".repeat(40),
          mode: "worktree",
        },
        project: {
          id: "e2e-project",
          name: "e2e-project-with-a-long-name",
          slug: "e2e-project-with-a-long-name",
        },
        branch: "wt/c-1a2b3c4d",
        head: "1".repeat(40),
        upstream: "origin/main",
        ahead: 2,
        behind: 0,
        changes: [
          {
            path: "src/components/a-very-long-file-name-that-cannot-wrap-inside-a-narrow-panel.tsx",
            originalPath: null,
            added: 12,
            deleted: 3,
            staged: false,
            unstaged: true,
            untracked: false,
            conflicted: false,
          },
          {
            path: "src/lib/coder/git-actions-and-everything-the-panel-writes.ts",
            originalPath: null,
            added: 40,
            deleted: 2,
            staged: true,
            unstaged: false,
            untracked: false,
            conflicted: false,
          },
        ],
        commits: [
          {
            sha: "abcdef1234567890",
            shortSha: "abcdef1",
            subject: "add the git actions with a subject long enough to need two lines",
            date: new Date().toISOString(),
            author: "e2e",
            refs: [],
            pushed: false,
          },
        ],
        scripts: [],
        commitsTruncated: false,
        remotes: [{ name: "origin", url: "https://github.com/acme/saale.git" }],
        stashes: 0,
      },
    }),
  );
  await page.route(new RegExp(`/api/coder/sessions/[^/]+/branches$`), (route) =>
    route.fulfill({
      json: {
        branches: [
          { name: "wt/c-1a2b3c4d", upstream: "", current: true },
          { name: "main", upstream: "origin/main", current: false },
        ],
      },
    }),
  );
  await page.route(new RegExp(`/api/coder/sessions/[^/]+/pull-request/generate$`), (route) =>
    route.fulfill({
      json: {
        draft: {
          title: "Add the git actions",
          body: "## Changes\n- git actions in the panel",
        },
      },
    }),
  );
  await page.route(new RegExp(`/api/coder/sessions/[^/]+/pull-request/suggestion$`), (route) =>
    route.fulfill({ json: { title: null } }),
  );
  await page.route(new RegExp(`/api/coder/sessions/[^/]+/pull-request$`), async (route) => {
    if (route.request().method() === "POST") {
      const posted = route.request().postDataJSON() as {
        title?: string;
        body?: string;
        draft?: boolean;
      };
      return route.fulfill({
        json: {
          pullRequest: {
            number: 42,
            title: posted.title ?? "",
            state: "OPEN",
            url: "https://github.com/acme/saale/pull/42",
            draft: posted.draft ?? false,
            reviewDecision: null,
            checks: null,
          },
        },
      });
    }
    return route.fulfill({ json: { pullRequest: null } });
  });
  await page.route(/\/api\/chat\/sessions\/[^/]+\/messages/, (route) =>
    route.fulfill({ json: { messages: [] } }),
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
  await page.route(/\/api\/chat\/sessions\/[^/]+\/stream/, (route) =>
    route.fulfill({ status: 200, contentType: "text/event-stream", body: "" }),
  );
  await page.route(new RegExp(`/api/coder/sessions/[^/]+/ports$`), (route) =>
    route.fulfill({
      json: {
        enabled: true,
        domain: "preview.e2e.test",
        setup: null,
        ports: [
          {
            port: 5173,
            address: "0.0.0.0",
            loopback: false,
            pid: 120,
            command: "node /app/node_modules/.bin/vite --host 0.0.0.0",
            url: "https://user-e2e-5173-0123456789abcdef01234567.preview.e2e.test",
          },
        ],
      },
    }),
  );
  await page.route(/preview\.e2e\.test/, (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><p>preview</p>" }),
  );
}

/** The app as the admin route serializes it: the summary, with its date as a string. */
type GithubAppPayload = Omit<GithubAppSummary, "updatedAt"> & { updatedAt: string };

/** A saved app, so the panel's destructive confirmation can be opened offline. */
async function mockGithubApp(page: Page) {
  const app: GithubAppPayload = {
    appId: "5674116",
    clientId: "Iv23liJl7QK5AbPMsDQ3",
    slug: "askguenther-test",
    name: "AskGuenther Test",
    ownerLogin: "Juli04",
    permissions: { contents: "write", metadata: "read", pull_requests: "write" },
    missingPermissions: [],
    enabled: true,
    updatedAt: NOW,
  };

  await page.route(/\/api\/admin\/github\/app$/, (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    return route.fulfill({
      json: {
        app,
        publicUrl: "https://saale.example.com",
        callbackUrl: "https://saale.example.com/api/integrations/github/installed",
        setupUrl: "https://saale.example.com/api/integrations/github/installed",
        connectedAccounts: 1,
        installations: 1,
        tokenPrecedence: "app",
      },
    });
  });
}

export const MODAL_SCENARIOS: ModalScenario[] = [
  // ── Shell ─────────────────────────────────────────────────────────────────
  {
    name: "dashboard · command palette",
    path: "/dashboard/chat",
    sources: ["src/components/layout/command-palette.tsx"],
    // The phone widths have no sidebar, so the bottom bar's search button is the way in.
    open: (page) => click(page, 'nav button[aria-label="Search"]'),
  },
  // ── Infrastructure ────────────────────────────────────────────────────────
  {
    name: "infra · add machine",
    path: "/dashboard/infra",
    sources: [MACHINE_DIALOG],
    open: (page) => openMachineDialog(page, 'button:has-text("Add Machine")'),
  },
  {
    name: "infra · setup ssh key",
    path: "/dashboard/infra",
    sources: [MACHINE_DIALOG],
    mock: mockMachineCreate,
    open: async (page) => {
      await openMachineDialog(page, 'button:has-text("Add Machine")');
      await visible(page, "#infra-name").fill("e2e-machine");
      await visible(page, "#infra-host").fill("example.com");
      await visible(page, "#infra-username").fill("deploy");
      await click(page, 'form button[type="submit"]');
      await page.locator(':text("Setup SSH Access"):visible').first().waitFor({ timeout: 10_000 });
    },
  },
  {
    name: "infra · edit machine",
    path: "/dashboard/infra",
    sources: [MACHINE_DIALOG],
    open: (page) => openMachineDialog(page, 'button[title="Edit"]'),
  },
  {
    name: "infra · remove machine confirmation",
    path: "/dashboard/infra",
    sources: [MACHINE_LIST],
    open: (page) => openMachineDialog(page, 'button[title="Remove"]'),
  },
  {
    name: "infra · machine notes",
    path: "/dashboard/infra",
    sources: [NOTES_DIALOG],
    mock: mockMachineNotes,
    open: (page) => openMachineDialog(page, 'button[title="View notes"]'),
  },
  {
    name: "infra · delete note confirmation",
    path: "/dashboard/infra",
    sources: [NOTES_DIALOG],
    mock: mockMachineNotes,
    open: async (page) => {
      await openMachineDialog(page, 'button[title="View notes"]');
      await clickText(page, "Deploy runbook");
      await click(page, 'button:has-text("Delete")');
    },
  },

  // ── Tasks ─────────────────────────────────────────────────────────────────
  {
    name: "tasks · new task",
    path: "/dashboard/tasks",
    sources: ["src/components/tasks/task-form.tsx"],
    open: (page) => click(page, 'button:has-text("New Task")'),
  },
  {
    name: "tasks · delete task confirmation",
    path: "/dashboard/tasks",
    sources: ["src/app/dashboard/tasks/page.tsx"],
    open: async (page) => {
      await click(page, '[data-slot="dropdown-menu-trigger"]');
      await click(page, '[role="menuitem"]:has-text("Delete")');
    },
  },
  {
    name: "tasks · chat from task",
    path: "/dashboard/tasks",
    sources: ["src/components/tasks/task-chat-dialog.tsx"],
    mock: async (page) => {
      await page.route(/\/api\/tasks(\?|$)/, (route) => {
        if (route.request().method() !== "GET") return route.fallback();
        return route.fulfill({
          json: {
            tasks: [
              {
                id: "e2e-task",
                title:
                  "A very long task title that must wrap instead of widening the dialog on small screens",
                description:
                  "Long-form task description used to exercise the task chat dialog at phone widths.",
                status: "pending",
                priority: "high",
                dueDate: NOW,
                tags: ["e2e", "layout"],
                order: 0,
                source: "manual",
                sourceEmailId: null,
                completedAt: null,
                createdAt: NOW,
                updatedAt: NOW,
              },
            ],
          },
        });
      });
    },
    open: async (page) => {
      await click(page, '[data-slot="dropdown-menu-trigger"]');
      await click(page, '[role="menuitem"]:has-text("Chat")');
    },
  },

  // ── Jobs ──────────────────────────────────────────────────────────────────
  {
    name: "jobs · new scheduled job",
    path: "/dashboard/jobs/scheduled",
    sources: ["src/components/jobs/job-dialog.tsx"],
    open: (page) => click(page, 'button:has-text("New job")'),
  },
  {
    name: "jobs · new automation",
    path: "/dashboard/jobs/automations",
    // The automation dialog carries the longest content in the app: a script and
    // a script's returned value, both of which used to widen auto-sized overlay
    // tracks.
    sources: [WATCHER_DIALOG],
    mock: mockWatchers,
    open: (page) => click(page, 'button:has-text("New automation")'),
  },
  {
    // The result step's widest variant: a project chat adds a select, a number
    // field, a model picker and a thinking select under one delivery choice.
    name: "jobs · new automation, result step",
    path: "/dashboard/jobs/automations",
    sources: [WATCHER_DIALOG],
    mock: mockWatchers,
    open: async (page) => {
      await openAutomationDialog(page);
      await visible(page, "#watcher-name").fill("Watch the inbox");
      await nextAutomationStep(page);
      await click(page, "#watcher-deliver");
      await clickText(page, "A project chat");
    },
  },
  {
    name: "jobs · new automation, review step",
    path: "/dashboard/jobs/automations",
    sources: [WATCHER_DIALOG],
    mock: mockWatchers,
    open: async (page) => {
      await openAutomationDialog(page);
      await visible(page, "#watcher-name").fill("Watch the inbox");
      await nextAutomationStep(page);
      // The script delivers it itself, which needs no target to be chosen.
      await click(page, "#watcher-deliver");
      await clickText(page, "The script sends it");
      await nextAutomationStep(page);
      await nextAutomationStep(page);
    },
  },
  {
    name: "jobs · delete a job confirmation",
    path: "/dashboard/jobs/scheduled",
    sources: ["src/components/jobs/job-list.tsx"],
    skip: "the instance's own jobs are locked, so no row carries the delete control",
  },
  {
    name: "jobs · delete an automation confirmation",
    path: "/dashboard/jobs/automations",
    sources: ["src/components/jobs/watcher-list.tsx"],
    skip: "needs an automation on the account; the e2e instance starts with none",
  },

  // ── Chat ──────────────────────────────────────────────────────────────────
  {
    name: "navigation · the drawer",
    path: "/dashboard/chat",
    sources: ["src/components/layout/mobile-nav-sheet.tsx"],
    open: (page) => click(page, 'button[aria-label="Open navigation"]'),
  },
  {
    name: "chat · delete selected chats",
    path: "/dashboard/chat",
    sources: [FORCE_DELETE_DIALOG, CHAT_SESSION_LIST],
    open: async (page) => {
      // At phone widths the session list only exists inside the sheet, so the
      // selection has to be started from there.
      await gotoChatSession(page, await ensureChatSession(page));
      await click(page, '[data-slot="sheet-trigger"]');
      const sheet = page.locator('[data-slot="sheet-content"]:visible').last();
      await sheet.locator('[data-slot="dropdown-menu-trigger"]').first().click();
      await click(page, '[role="menuitem"]:has-text("Select chat")');
      await click(page, 'button[aria-label="Delete 1 selected chat"]');
    },
  },
  {
    name: "chat · delete failure",
    path: "/dashboard/chat",
    sources: [CHAT_ERROR_DIALOG],
    mock: mockChatDeleteError,
    open: (page) => click(page, `button[aria-label="Delete failed for ${DELETE_ERROR_TITLE}"]`),
  },
  {
    name: "chat · archive failure",
    path: "/dashboard/chat",
    sources: [CHAT_ERROR_DIALOG],
    mock: mockChatArchiveError,
    open: (page) => click(page, `button[aria-label="Archive failed for ${ARCHIVE_ERROR_TITLE}"]`),
  },
  {
    name: "chat · delete a subagent confirmation",
    path: "/dashboard/chat",
    sources: [FORCE_DELETE_DIALOG, SUBAGENT_DELETE_DIALOG, CHAT_SESSION_LIST],
    mock: mockSubagentFold,
    open: async (page) => {
      await click(page, `[aria-label="Actions for ${SUBAGENT_PARENT_TITLE}"]`);
      await click(page, '[role="menuitem"]:has-text("Delete 2 subagents")');
    },
  },
  {
    name: "chat · share dialog",
    path: "/dashboard/chat",
    sources: ["src/components/chat/share-button.tsx"],
    open: async (page) => {
      await gotoChatSession(page, await ensureChatSession(page));
      await click(page, '[data-slot="dialog-trigger"]');
    },
  },
  {
    name: "chat · image lightbox",
    path: "/dashboard/chat",
    sources: ["src/components/chat/image-lightbox.tsx"],
    open: async (page) => {
      // Dedicated session: the shared one may be busy while other scenarios
      // post into it, and a busy session queues the message out of the list.
      const res = await page.request.post("/api/chat/sessions", {
        data: { title: "Modal layout guardrail chat lightbox" },
      });
      const body = (await res.json()) as { session?: { id?: string } };
      if (!body.session?.id)
        throw new Error(`failed to create lightbox chat session: ${res.status()}`);
      const sessionId = body.session.id;

      // Block the SSE stream in the browser: the seeded message sets a pending
      // prompt, and a real stream connection would claim it and start an agent
      // run the guardrail doesn't need.
      await page.route(/\/api\/chat\/sessions\/[^/]+\/stream/, (route) =>
        route.fulfill({ status: 200, contentType: "text/event-stream", body: "" }),
      );

      // Stage the image the way the composer does, then send its id.
      const fixture = Buffer.from(PNG_1X1, "base64");
      const init = await page.request.post("/api/files/upload/init", {
        data: { path: "", name: "e2e-lightbox.png", size: fixture.length, inbox: true },
      });
      const { uploadId } = (await init.json()) as { uploadId: string };
      await page.request.put(`/api/files/upload/chunk?index=0&id=${uploadId}`, {
        data: fixture,
        headers: { "Content-Type": "application/octet-stream" },
      });
      const sent = await page.request.post(`/api/chat/sessions/${sessionId}/messages`, {
        data: {
          content: "e2e lightbox fixture",
          attachments: [
            {
              uploadId,
              fileName: "e2e-lightbox.png",
              mimeType: "image/png",
              size: fixture.length,
            },
          ],
        },
      });
      if (!sent.ok())
        throw new Error(`failed to seed lightbox message: ${sent.status()} ${await sent.text()}`);

      await gotoChatSession(page, sessionId);
      await click(page, 'button[aria-label="View e2e-lightbox.png"]');
    },
  },
  {
    name: "chat · compaction confirmation",
    path: "/dashboard/chat",
    sources: ["src/components/chat/token-usage-display.tsx"],
    open: async (page) => {
      await gotoChatSession(page, await ensureChatSession(page));
      await click(page, 'button[aria-label*="compact" i]');
    },
  },
  {
    name: "chat · message stats",
    path: "/dashboard/chat",
    kind: "popover",
    sources: [MESSAGE_STATS],
    mock: mockMessageStats,
    open: async (page) => {
      await gotoChatSession(page, await ensureChatSession(page));
      // A tap opens it, which is also how a phone reaches it.
      await click(page, 'button[aria-label="Token usage and cost for this response"]');
    },
  },
  {
    name: "chat · slash command picker",
    path: "/dashboard/chat",
    sources: ["src/components/chat/command-sheet.tsx"],
    open: async (page) => {
      await gotoChatSession(page, await ensureChatSession(page));
      const composer = visible(page, 'textarea[placeholder="Message Saale"]');
      // A command that takes arguments lands in the composer as `/model ` so
      // they can be filled in; Enter on that line runs it and opens its sheet.
      await composer.fill("/model ");
      await composer.press("Enter");
      await page.locator('[data-slot="sheet-content"]').waitFor({ state: "visible" });
    },
  },
  {
    name: "chat · thinking effort",
    path: "/dashboard/chat",
    sources: ["src/components/shared/model-picker.tsx"],
    mock: async (page) => {
      await page.route("**/api/providers/models*", (route) =>
        route.fulfill({
          json: {
            providers: [{ id: "llama.cpp", name: "llama.cpp", modelCount: 1 }],
            models: {
              "llama.cpp": [
                { id: "muse-glimmer-1.5-30b", name: "muse-glimmer-1.5-30b", reasoning: true },
              ],
            },
            totalModels: 1,
            disabledModels: [],
          },
        }),
      );
      await page.route("**/api/models/thinking-levels*", (route) =>
        route.fulfill({
          json: { reasoning: true, levels: ["off", "low", "medium", "high", "xhigh"] },
        }),
      );
    },
    open: async (page) => {
      await gotoChatSession(page, await ensureChatSession(page));
      await click(page, '[aria-label^="Model:"]');
      await click(page, '[title="Change thinking effort"]');
      await page.locator('[data-slot="dialog-content"]').waitFor({ state: "visible" });
    },
  },
  {
    name: "chat · session panel",
    path: "/dashboard/chat",
    sources: ["src/components/session/session-panel.tsx"],
    open: async (page) => {
      await gotoChatSession(page, await ensureChatSession(page));
      await click(page, 'button[aria-label="Files and automations"]');
      await page.locator('[data-slot="sheet-content"]:visible').waitFor();
    },
  },
  {
    name: "chat · linked watchers",
    path: "/dashboard/chat",
    sources: ["src/components/session/session-panel.tsx"],
    mock: async (page) => {
      // The header button only appears when the session has linked watchers,
      // so the listing is stubbed  the guardrail is the panel's layout, not
      // the watcher data.
      await page.route(/\/api\/chat\/sessions\/[^/]+\/automations/, (route) =>
        route.fulfill({
          json: {
            watchers: [
              {
                id: "e2e-watch-1",
                name: "deploy-watch",
                enabled: true,
                cronExpression: "*/5 * * * *",
                lastTickAt: NOW,
                lastFiredAt: NOW,
                lastError: "fetch failed: ECONNRESET",
                fireCount: 3,
              },
              {
                id: "e2e-watch-2",
                name: "inbox-digest",
                enabled: false,
                cronExpression: "0 * * * *",
                lastTickAt: null,
                lastFiredAt: null,
                lastError: null,
                fireCount: 0,
              },
            ],
          },
        }),
      );
    },
    open: async (page) => {
      await gotoChatSession(page, await ensureChatSession(page));
      await click(page, 'button[title="Linked automations"]');
    },
  },

  // ── Settings ──────────────────────────────────────────────────────────────
  {
    name: "settings · section picker",
    path: settingsSection("models").href,
    sources: ["src/components/layout/section-picker.tsx"],
    open: (page) => click(page, '[aria-label^="Settings section:"]'),
  },
  {
    name: "settings · add memory",
    path: SETTINGS,
    sources: [MEMORIES_TAB],
    open: async (page) => {
      await openSettingsSection(page, "memories");
      await click(page, 'button:has-text("Add Memory")');
    },
  },
  {
    name: "settings · edit memory",
    path: SETTINGS,
    sources: [MEMORIES_TAB],
    mock: mockMemories,
    open: async (page) => {
      await openSettingsSection(page, "memories");
      await openRowMenu(page, "very long memory title");
      await click(page, '[role="menuitem"]:has-text("Edit")');
    },
  },
  {
    name: "settings · delete memory confirmation",
    path: SETTINGS,
    sources: [MEMORIES_TAB],
    mock: mockMemories,
    open: async (page) => {
      await openSettingsSection(page, "memories");
      await openRowMenu(page, "very long memory title");
      await click(page, '[role="menuitem"]:has-text("Delete")');
    },
  },
  {
    name: "settings · new prompt",
    path: SETTINGS,
    sources: [PROMPTS_TAB, PROMPT_DIALOG],
    open: async (page) => {
      await openSettingsSection(page, "prompts");
      await click(page, 'button:has-text("New prompt")');
    },
  },
  {
    name: "settings · edit prompt",
    path: SETTINGS,
    sources: [PROMPT_DIALOG],
    mock: mockPrompts,
    open: async (page) => {
      await openSettingsSection(page, "prompts");
      await openRowMenu(page, "/review");
      await click(page, '[role="menuitem"]:has-text("Edit")');
    },
  },
  {
    name: "settings · delete prompt confirmation",
    path: SETTINGS,
    sources: [PROMPTS_TAB],
    mock: mockPrompts,
    open: async (page) => {
      await openSettingsSection(page, "prompts");
      await openRowMenu(page, "/review");
      await click(page, '[role="menuitem"]:has-text("Delete")');
    },
  },
  {
    name: "settings · link telegram",
    path: SETTINGS,
    sources: ["src/components/integrations/telegram-card.tsx"],
    open: async (page) => {
      await openSettingsSection(page, "integrations");
      await click(page, 'button:has-text("Link Telegram")');
    },
  },
  {
    name: "settings · connect github",
    path: SETTINGS,
    sources: ["src/components/integrations/github-card.tsx"],
    mock: mockGithubSignIn,
    open: async (page) => {
      await openSettingsSection(page, "integrations");
      await click(page, 'button:has-text("Connect GitHub")');
    },
  },
  {
    name: "settings · unlink telegram confirmation",
    path: SETTINGS,
    sources: ["src/app/dashboard/settings/sections/integrations-section.tsx"],
    mock: mockTelegramLinked,
    open: async (page) => {
      await openSettingsSection(page, "integrations");

      // Anchor on the mocked display name: it only exists inside the Telegram
      // box, so the row menu is unambiguous even though the shell has its own.
      const box = page
        .locator("div")
        .filter({ hasText: "Test Operator" })
        .filter({ has: page.locator('[data-slot="dropdown-menu-trigger"]') })
        .last();
      await box.locator('[data-slot="dropdown-menu-trigger"]').click();
      await click(page, '[role="menuitem"]:has-text("Unlink")');
    },
  },
  {
    name: "settings · remove an environment variable",
    path: SETTINGS,
    sources: [SANDBOX_ENV_CARD],
    mock: mockSandboxEnv,
    open: async (page) => {
      await openSettingsSection(page, "integrations");
      await click(page, 'button[aria-label="Remove GITHUB_PERSONAL_ACCESS_TOKEN"]');
    },
  },
  {
    name: "settings · unlink a provider",
    path: SETTINGS,
    sources: [PROVIDER_CONNECTIONS],
    mock: mockLinkedProvider,
    open: async (page) => {
      await openSettingsSection(page, "models");
      await click(page, 'button:has-text("Actions for Anthropic")');
      await click(page, '[role="menuitem"]:has-text("Disconnect")');
    },
  },
  {
    name: "settings · connect provider",
    path: SETTINGS,
    sources: [PROVIDER_LOGIN_SHEET],
    mock: mockProviderSignIn,
    open: async (page) => {
      await openSettingsSection(page, "models");
      await click(page, 'button:has-text("Manage providers")');
      await click(page, 'button:has-text("Sign in")');
      await page.locator(':text("Connect OpenCode Zen"):visible').first().waitFor({
        timeout: 10_000,
      });
    },
  },
  {
    name: "settings · add provider",
    path: SETTINGS,
    sources: [PROVIDER_ADD_SHEET],
    mock: mockProviderSignIn,
    open: async (page) => {
      await openSettingsSection(page, "models");
      await click(page, 'button:has-text("Manage providers")');
      await page
        .locator('input[aria-label="Search providers"]:visible')
        .first()
        .waitFor({ timeout: 10_000 });
    },
  },
  {
    name: "settings · model limits",
    path: SETTINGS,
    sources: [MODEL_LIMITS_SHEET],
    mock: mockConfigurableModels,
    open: async (page) => {
      await openSettingsSection(page, "models");
      await click(page, '[title="Set this model\'s context window and output cap"]');
    },
  },
  {
    name: "settings · add mcp server",
    path: SETTINGS,
    sources: [MCP_DIALOG],
    mock: mockMcpServers,
    open: async (page) => {
      await openSettingsSection(page, "integrations");
      await click(page, '[aria-label="Add server"]');
    },
  },
  {
    name: "settings · add mcp command server",
    path: SETTINGS,
    sources: [MCP_DIALOG],
    mock: mockMcpServers,
    open: async (page) => {
      await openSettingsSection(page, "integrations");
      await click(page, '[aria-label="Add server"]');
      await click(page, '[aria-label="Connection"]');
      await clickText(page, "Command in workspace");
    },
  },
  {
    name: "settings · mcp command server with variables",
    path: SETTINGS,
    sources: [MCP_DIALOG],
    mock: mockMcpServers,
    open: async (page) => {
      await openSettingsSection(page, "integrations");
      await click(page, '[aria-label="Actions for workspace_files"]');
      await clickText(page, "Edit");
    },
  },
  {
    name: "settings · mcp server access step",
    path: SETTINGS,
    sources: [MCP_DIALOG],
    mock: mockMcpServers,
    open: async (page) => {
      await openSettingsSection(page, "integrations");
      await click(page, '[aria-label="Actions for homeassistant"]');
      await clickText(page, "Edit");
      await clickText(page, "Continue");
    },
  },
  {
    name: "settings · mcp server tools step",
    path: SETTINGS,
    sources: [MCP_DIALOG],
    mock: mockMcpServers,
    open: async (page) => {
      await openSettingsSection(page, "integrations");
      await click(page, '[aria-label="Actions for homeassistant"]');
      await clickText(page, "Edit");
      await click(page, '[aria-label="Go to Tools"]');
    },
  },
  {
    name: "settings · mcp server sign in step",
    path: SETTINGS,
    sources: [MCP_DIALOG],
    mock: mockMcpServers,
    open: async (page) => {
      await openSettingsSection(page, "integrations");
      await click(page, '[aria-label="Actions for homeassistant"]');
      await clickText(page, "Edit");
      await click(page, '[aria-label="Go to Sign in"]');
    },
  },
  {
    name: "settings · import mcp config",
    path: SETTINGS,
    sources: ["src/components/mcp/mcp-import-dialog.tsx"],
    mock: mockMcpServers,
    open: async (page) => {
      await openSettingsSection(page, "integrations");
      await click(page, '[aria-label="Import config"]');
    },
  },
  {
    name: "settings · add skill",
    path: SETTINGS,
    sources: [SKILL_ADD_DIALOG],
    mock: mockSkills,
    open: async (page) => {
      await openSettingsSection(page, "integrations");
      await click(page, '[aria-label="Add skill"]');
    },
  },
  {
    name: "settings · remove skill confirmation",
    path: SETTINGS,
    sources: [SKILLS_PANEL],
    mock: mockSkills,
    open: async (page) => {
      await openSettingsSection(page, "integrations");
      await click(page, '[aria-label="Actions for sofa"]');
      await clickText(page, "Remove");
    },
  },
  {
    name: "settings · remove mcp server confirmation",
    path: SETTINGS,
    sources: [MCP_MANAGER],
    mock: mockMcpServers,
    open: async (page) => {
      await openSettingsSection(page, "integrations");
      await click(page, '[aria-label="Actions for homeassistant"]');
      await clickText(page, "Remove");
    },
  },
  {
    name: "settings · add email account",
    path: SETTINGS,
    sources: ["src/components/mail/account-sheet.tsx"],
    open: async (page) => {
      await openSettingsSection(page, "email");
      await click(page, 'button:has-text("Add Account")');
    },
  },
  {
    name: "settings · add caldav account",
    path: SETTINGS,
    sources: ["src/components/calendar/calendar-account-dialog.tsx"],
    open: async (page) => {
      await openSettingsSection(page, "calendar");
      await click(page, 'button:has-text("Add CalDAV")');
    },
  },
  {
    name: "settings · add calendar subscription",
    path: SETTINGS,
    sources: ["src/components/calendar/subscription-dialog.tsx"],
    open: async (page) => {
      await openSettingsSection(page, "calendar");
      await click(page, 'button:has-text("Add Subscription")');
    },
  },
  {
    name: "settings · remove calendar subscription confirmation",
    path: SETTINGS,
    sources: ["src/app/dashboard/settings/sections/calendar-section.tsx"],
    mock: mockCalendarSubscriptions,
    open: async (page) => {
      await openSettingsSection(page, "calendar");
      await click(page, '[data-slot="dropdown-menu-trigger"]');
      await click(page, '[role="menuitem"]:has-text("Remove")');
    },
  },
  {
    name: "settings · telegram link",
    path: SETTINGS,
    sources: ["src/components/integrations/telegram-card.tsx"],
    mock: mockTelegramLinked,
    open: async (page) => {
      await openSettingsSection(page, "integrations");

      // Anchor on the mocked link's name  it only exists inside this card, so
      // the row menu is unambiguous even though the shell has its own menus.
      // Filtering by the trigger too picks the card itself, not the inner div
      // that happens to hold the text.
      const card = page
        .locator("div")
        .filter({ hasText: "Test Operator" })
        .filter({ has: page.locator('[data-slot="dropdown-menu-trigger"]') })
        .last();
      await card.locator('[data-slot="dropdown-menu-trigger"]').click();
      await click(page, '[role="menuitem"]:has-text("Link a different account")');
      await click(page, 'button:has-text("Get link code")');
    },
  },

  // ── Calendar ──────────────────────────────────────────────────────────────
  {
    name: "calendar · new event",
    path: "/dashboard/calendar",
    sources: ["src/components/calendar/event-dialog.tsx"],
    open: (page) => click(page, 'button:has-text("New Event")'),
  },
  {
    name: "calendar · add calendar sheet",
    path: "/dashboard/calendar",
    sources: ["src/components/calendar/calendar-sidebar.tsx"],
    open: (page) => click(page, 'button[aria-label="Add calendar"]'),
  },
  {
    name: "calendar · delete event confirmation",
    path: "/dashboard/calendar",
    sources: ["src/app/dashboard/calendar/page.tsx"],
    skip: "requires an event on the grid  the e2e user has a local calendar but no seeded event",
  },
  {
    name: "calendar · event details",
    path: "/dashboard/calendar",
    sources: ["src/components/calendar/event-view-sheet.tsx"],
    skip: "requires an event on the grid  the e2e user has a local calendar but no seeded event",
  },

  // ── Mail ──────────────────────────────────────────────────────────────────
  {
    name: "mail · compose",
    path: "/dashboard/mail",
    sources: ["src/components/mail/mail-composer-modal.tsx"],
    open: (page) => click(page, 'button[aria-label="New message"]'),
  },
  {
    name: "mail · email detail",
    path: "/dashboard/mail",
    sources: ["src/components/mail/email-detail-sheet.tsx"],
    mock: mockMailbox,
    open: (page) => click(page, '[data-testid="thread-row"]'),
  },
  {
    name: "mail · reply / forward",
    path: "/dashboard/mail",
    sources: ["src/components/mail/mail-composer-modal.tsx"],
    mock: mockMailbox,
    open: async (page) => {
      await click(page, '[data-testid="thread-row"]');
      await click(page, 'button[title="Reply"]');
    },
  },
  {
    name: "mail · folders",
    path: "/dashboard/mail",
    sources: ["src/components/mail/inbox.tsx"],
    open: (page) => click(page, 'button[aria-label="Folders"]'),
  },

  // ── Contacts ────────────────────────────────────────────────────────────
  {
    name: "contacts · new contact",
    path: "/dashboard/contacts",
    sources: ["src/components/contacts/contact-sheet.tsx"],
    open: async (page) => {
      await click(page, 'button:has-text("New Contact")');
    },
  },
  {
    name: "contacts · edit contact",
    path: "/dashboard/contacts",
    sources: ["src/components/contacts/contact-sheet.tsx"],
    mock: mockContacts,
    open: async (page) => {
      await visible(page, 'div.group:has-text("extremely long contact display name")')
        .first()
        .click();
    },
  },
  {
    name: "contacts · delete contact confirmation",
    path: "/dashboard/contacts",
    sources: ["src/components/contacts/contacts-panel.tsx"],
    mock: mockContacts,
    open: async (page) => {
      await openRowMenu(page, "extremely long contact display name");
      await click(page, '[role="menuitem"]:has-text("Delete")');
    },
  },
  {
    name: "admin · remove github app confirmation",
    path: "/admin/settings/github",
    sources: ["src/components/admin/github-app-panel.tsx"],
    mock: mockGithubApp,
    open: (page) => click(page, 'button:has-text("Remove")'),
  },
  {
    name: "admin · remove mail relay confirmation",
    path: "/admin/settings/mail",
    sources: ["src/components/admin/admin-settings/mail-section.tsx"],
    mock: async (page) => {
      await page.route(/\/api\/admin\/mail$/, (route) =>
        route.request().method() === "GET"
          ? route.fulfill({
              json: {
                mail: {
                  configured: true,
                  enabled: true,
                  host: "smtp.a-very-long-relay-hostname.example.com",
                  port: 587,
                  security: "starttls",
                  username: "saale",
                  fromAddress: "saale@a-very-long-relay-hostname.example.com",
                  fromName: "Saale",
                  hasPassword: true,
                  updatedAt: null,
                  updatedByUserId: null,
                },
              },
            })
          : route.fallback(),
      );
    },
    open: async (page) => {
      await click(page, 'button:has-text("Remove")');
    },
  },
  {
    name: "admin · add identity provider",
    path: "/admin/settings/sso",
    sources: ["src/components/admin/admin-settings/sso-provider-sheet.tsx"],
    open: async (page) => {
      await click(page, 'button[aria-label="Add provider"]');
    },
  },
  {
    name: "admin · edit identity provider",
    path: "/admin/settings/sso",
    sources: ["src/components/admin/admin-settings/sso-provider-sheet.tsx"],
    mock: mockSsoProviders,
    open: async (page) => {
      await click(page, 'div.group:has-text("Company SSO")');
    },
  },
  {
    name: "admin · remove identity provider confirmation",
    path: "/admin/settings/sso",
    sources: ["src/components/admin/admin-settings/sso-section.tsx"],
    mock: mockSsoProviders,
    open: async (page) => {
      await openRowMenu(page, "Company SSO");
      await click(page, '[role="menuitem"]:has-text("Remove")');
    },
  },
  {
    name: "settings · remove email account confirmation",
    path: SETTINGS,
    sources: ["src/app/dashboard/settings/sections/email-section.tsx"],
    skip: "requires a connected IMAP/SMTP account",
  },
  {
    name: "settings · sync refused",
    path: SETTINGS,
    sources: ["src/app/dashboard/settings/components/settings-error-dialog.tsx"],
    skip: "needs a sync that answers with a reason  no account in the e2e instance is connected",
  },

  {
    name: "settings · two-factor setup",
    path: SETTINGS,
    sources: ["src/components/auth/two-factor-dialog.tsx"],
    open: async (page) => {
      await openSettingsSection(page, "security");
      await click(page, 'button:has-text("Set up two-factor")');
    },
  },
  {
    name: "settings · two-factor disable / backup codes",
    path: SETTINGS,
    sources: ["src/components/auth/two-factor-dialog.tsx"],
    skip: "only reachable once a user has enabled 2FA, which the shared e2e account never does",
  },

  // ── Coder ─────────────────────────────────────────────────────────────────
  {
    name: "coder · new project",
    path: "/dashboard/coder",
    sources: [CODER_CREATE_DIALOG],
    mock: mockCoderProjects,
    open: async (page) => {
      await click(page, 'button:has-text("New project")');
      await click(page, 'button:has-text("Next")');
    },
  },
  {
    // A documents project skips the chat questions, so the second step is the
    // tools either way.
    name: "coder · new project, documents",
    path: "/dashboard/coder",
    sources: [CODER_CREATE_DIALOG],
    mock: mockCoderProjects,
    open: async (page) => {
      await click(page, 'button:has-text("New project")');
      await click(page, 'button:has-text("Documents")');
      await click(page, 'button:has-text("Next")');
    },
  },
  {
    name: "coder · project settings",
    path: "/dashboard/coder",
    sources: [PROJECT_SETTINGS_SHEET],
    mock: mockCoderProjects,
    open: async (page) => {
      await openRowMenu(page, "e2e-project-with-a-long-name");
      await click(page, '[role="menuitem"]:has-text("Project settings")');
    },
  },
  {
    name: "coder · project settings tools tab",
    path: "/dashboard/coder",
    sources: [PROJECT_SETTINGS_SHEET],
    mock: mockProjectMcpServers,
    open: async (page) => {
      await openRowMenu(page, "e2e-project-with-a-long-name");
      await click(page, '[role="menuitem"]:has-text("Project settings")');
      await click(page, '[role="tab"]:has-text("Tools")');
    },
  },
  {
    name: "coder · project settings members tab",
    path: "/dashboard/coder",
    sources: [PROJECT_SETTINGS_SHEET],
    mock: mockCoderProjects,
    open: async (page) => {
      await openRowMenu(page, "e2e-project-with-a-long-name");
      await click(page, '[role="menuitem"]:has-text("Project settings")');
      await click(page, '[role="tab"]:has-text("Members")');
    },
  },
  {
    name: "coder · new document",
    path: "/dashboard/coder/e2e-docs",
    sources: [CODER_NEW_DOCUMENT],
    mock: mockCoderDocsProject,
    open: (page) => click(page, '[aria-label="New document"]'),
  },
  {
    name: "coder · delete project confirmation",
    path: "/dashboard/coder",
    sources: [FORCE_DELETE_DIALOG, CODER_PROJECTS_INDEX],
    mock: mockCoderProjects,
    open: async (page) => {
      await openRowMenu(page, "e2e-project-with-a-long-name");
      await click(page, '[role="menuitem"]:has-text("Delete project")');
    },
  },
  {
    name: "coder · delete chat confirmation",
    path: "/dashboard/coder/e2e-project",
    sources: [FORCE_DELETE_DIALOG, DELETE_CHAT_DIALOG],
    mock: mockCoderProjects,
    open: async (page) => {
      await click(page, '[aria-label^="Actions for A coder chat with a long title"]');
      await click(page, '[role="menuitem"]:has-text("Delete chat")');
    },
  },
  {
    name: "coder · archive confirmation",
    path: "/dashboard/coder/e2e-project",
    sources: [FORCE_DELETE_DIALOG, CHAT_SESSION_LIST],
    mock: mockCoderArchiveRefusal,
    open: async (page) => {
      await click(
        page,
        '[aria-label="Actions for A coder chat with a long title that has to wrap instead of widen"]',
      );
      await click(page, '[role="menuitem"]:has-text("Archive chat")');
    },
  },
  {
    name: "coder · chat list sheet",
    path: "/dashboard/coder/e2e-project/e2e-coder-chat",
    sources: ["src/components/layout/mobile-nav-sheet.tsx"],
    mock: mockCoderChat,
    open: (page) => click(page, '[aria-label="Open chat list"]'),
  },
  {
    name: "coder · commit dialog",
    path: "/dashboard/coder/e2e-project/e2e-coder-chat",
    sources: ["src/components/coder/commit-dialog.tsx"],
    mock: mockCoderChat,
    open: async (page) => {
      await click(page, '[aria-label="Open worktree panel"]');
      await click(page, 'button:has-text("Commit…")');
    },
  },
  {
    name: "coder · create pull request dialog",
    path: "/dashboard/coder/e2e-project/e2e-coder-chat",
    sources: ["src/components/coder/create-pull-request-dialog.tsx"],
    mock: mockCoderChat,
    open: async (page) => {
      await click(page, '[aria-label="Open worktree panel"]');
      await click(page, '[aria-label="More git actions"]');
      await click(page, '[role="menuitem"]:has-text("Create pull request")');
    },
  },
  {
    name: "coder · discard changes confirmation",
    path: "/dashboard/coder/e2e-project/e2e-coder-chat",
    sources: ["src/components/coder/discard-dialog.tsx"],
    mock: mockCoderChat,
    open: async (page) => {
      await click(page, '[aria-label="Open worktree panel"]');
      await click(page, '[aria-label^="Actions for a-very-long-file-name"]');
      await click(page, '[role="menuitem"]:has-text("Discard changes")');
    },
  },
  {
    name: "coder · new branch dialog",
    path: "/dashboard/coder/e2e-project/e2e-coder-chat",
    sources: ["src/components/coder/branch-dialog.tsx"],
    mock: mockCoderChat,
    open: async (page) => {
      await click(page, '[aria-label="Open worktree panel"]');
      await click(page, '[aria-label="Branches"]');
      await click(page, '[role="menuitem"]:has-text("New branch")');
    },
  },
  {
    // The panel a documents chat opens on a phone: a folder, without the git
    // tabs a code chat's sheet carries.
    name: "coder · documents panel sheet",
    path: "/dashboard/coder/e2e-docs/e2e-docs-chat",
    sources: ["src/components/session/session-panel.tsx"],
    mock: mockCoderDocsChat,
    open: (page) => click(page, '[aria-label="Open documents panel"]'),
  },
  {
    name: "coder · worktree sheet",
    path: "/dashboard/coder/e2e-project/e2e-coder-chat",
    sources: ["src/components/session/session-panel.tsx"],
    mock: mockCoderChat,
    open: async (page) => {
      await click(page, '[aria-label="Open worktree panel"]');
      await click(page, '[role="tab"]:has-text("Terminal")');
    },
  },

  // ── Files ─────────────────────────────────────────────────────────────────
  {
    name: "files · new folder",
    path: "/dashboard/files",
    sources: ["src/components/files/file-prompt-sheet.tsx"],
    mock: mockFiles,
    open: async (page) => {
      await click(page, 'button[aria-label="More actions"]');
      await click(page, '[role="menuitem"]:has-text("New folder")');
    },
  },
  {
    name: "files · delete confirmation",
    path: "/dashboard/files",
    sources: ["src/components/files/file-delete-dialog.tsx"],
    mock: mockFiles,
    open: async (page) => {
      await click(page, `button[aria-label="Actions for ${FILES_NOTES}"]`);
      await click(page, '[role="menuitem"]:has-text("Delete")');
    },
  },
  {
    name: "files · move an entry",
    path: "/dashboard/files",
    sources: ["src/components/files/file-move-dialog.tsx"],
    mock: mockFiles,
    open: async (page) => {
      await click(page, `button[aria-label="Actions for ${FILES_NOTES}"]`);
      await click(page, '[role="menuitem"]:has-text("Move to")');
    },
  },
  {
    name: "files · discard a tab's unsaved text",
    path: "/dashboard/files",
    sources: ["src/app/dashboard/files/page.tsx"],
    mock: mockFiles,
    open: async (page) => {
      await click(page, `button:has-text("${FILES_NOTES}")`);
      // Monaco boots after the file arrives, and the tab only asks once the
      // editor holds something the file itself does not.
      const editor = visible(page, ".monaco-editor");
      await editor.waitFor({ state: "visible", timeout: 30_000 });
      await editor.locator(".view-lines").click();
      await page.keyboard.press("ControlOrMeta+End");
      await page.keyboard.type("edited");
      await page.waitForFunction(
        () => document.querySelector('[title="Unsaved changes"]') !== null,
        undefined,
        { timeout: 10_000 },
      );
      await click(page, `[aria-label="Close ${FILES_NOTES}"]`);
    },
  },

  // ── Admin ─────────────────────────────────────────────────────────────────
  {
    name: "admin · telegram bot",
    path: "/admin/settings/telegram",
    sources: ["src/components/admin/telegram-bot-panel.tsx"],
    skip: "admin-only surface  the overlay needs a configured bot to render its trigger",
  },
  {
    name: "admin · user dialogs",
    path: "/admin/users/accounts",
    sources: ["src/components/admin/users-area.tsx"],
    skip: "not automated yet  the admin overlays need their own `open` steps",
  },
  {
    name: "admin · install plugin",
    path: "/admin/plugins/installed",
    sources: ["src/components/admin/plugin-dialogs.tsx"],
    open: async (page) => {
      await click(page, 'button[aria-label="Install"]');
      await visible(page, "#plugin-spec").waitFor({ state: "visible", timeout: 10_000 });
    },
  },
  {
    name: "chat · plugin dialog",
    path: "/dashboard/chat",
    sources: ["src/components/chat/plugin-dialog.tsx"],
    // A live plugin opens this one mid-run; seeding the request it would write
    // gives the same dialog without spending a model call.
    open: async (page) => {
      const sessionId = await seedPendingPluginDialog(page);
      await gotoAndSettle(page, `/dashboard/chat/${sessionId}`);
      const dialog = visible(page, "text=Deploy saale@2026.10.26 to production?");
      // The chat polls for pending dialogs every few seconds; a seed the server
      // read before it was written is worth another seed, not a failed run.
      await dialog.waitFor({ state: "visible", timeout: 15_000 }).catch(async (err) => {
        console.warn("e2e: the plugin dialog never showed, seeding it again", err);
        await seedPendingPluginDialog(page);
        await dialog.waitFor({ state: "visible", timeout: 15_000 });
      });
    },
  },
  {
    name: "admin · add role",
    path: "/admin/roles",
    sources: ["src/app/admin/roles/page.tsx"],
    open: async (page) => {
      await click(page, 'button[title="Create a role"]');
      await visible(page, "#role-name").waitFor({ state: "visible", timeout: 10_000 });
    },
  },
  {
    name: "admin · delete shared prompt",
    path: "/admin/settings/shared-prompts",
    sources: [SHARED_PROMPTS_SECTION, CONFIRM_DIALOG],
    mock: mockSharedPrompts,
    open: async (page) => {
      await click(page, 'button:has-text("Actions for /review")');
      await click(page, '[role="menuitem"]:has-text("Delete")');
    },
  },
  {
    name: "admin · delete a shared mcp server",
    path: "/admin/settings/shared-mcp",
    sources: [SHARED_MCP_SECTION],
    mock: mockSharedMcpServers,
    open: async (page) => {
      await openRowMenu(page, "instance_knowledge");
      await click(page, '[role="menuitem"]:has-text("Remove")');
    },
  },
  {
    name: "console · changelog",
    path: "/dashboard/chat",
    sources: ["src/components/layout/changelog-sheet.tsx"],
    // The footer that opens it is desktop-only (`app-shell.tsx` hides the
    // console sidebar below md), so a phone run has nothing to click.
    viewport: DESKTOP_VIEWPORT,
    // A long entry is the case that would push the sheet sideways at 320px.
    mock: (page) => mockChangelog(page, "none"),
    open: (page) => click(page, 'button[title="Changelog"]'),
  },
  {
    name: "console · update available",
    path: "/dashboard/chat",
    sources: ["src/components/layout/changelog-sheet.tsx"],
    viewport: DESKTOP_VIEWPORT,
    mock: (page) => mockChangelog(page, "available"),
    open: (page) => click(page, `button[title="Release ${LATEST_RELEASE.version} is available"]`),
  },
  {
    name: "workspaces · delete orphaned directory",
    path: "/admin/users/workspaces",
    sources: ["src/components/admin/workspaces-area.tsx"],
    // CI has no mounted volume, so the row this dialog hangs off is stubbed.
    mock: async (page) => {
      await page.route(/\/api\/admin\/workspaces$/, (route) => {
        if (route.request().method() !== "GET") return route.fallback();
        return route.fulfill({
          json: {
            rows: [
              {
                identity: "user-9f2c1b7d4e88",
                kind: "orphan",
                owner: null,
                bytes: 3_550_000_000,
                container: "stopped",
                running: 0,
              },
            ],
            volume: { total: 271_432_994_816, free: 59_989_630_976 },
            measuredAt: Date.now(),
            measuring: false,
            error: null,
          },
        });
      });
    },
    open: async (page) => {
      await click(page, '[aria-label="Actions for user-9f2c1b7d4e88"]');
      await click(page, '[role="menuitem"]:has-text("Delete directory")');
    },
  },
];
