import { beforeEach, describe, expect, it, vi } from "vitest";

const coder = vi.hoisted(() => ({ loadCoderSession: vi.fn() }));
vi.mock("@/lib/coder/changes", () => coder);

const git = vi.hoisted(() => ({ runGit: vi.fn() }));
vi.mock("@/lib/coder/git", () => git);

const settings = vi.hoisted(() => ({
  ensureUserSettings: vi.fn(),
  ensureAdminSettings: vi.fn(),
  setSetting: vi.fn(),
}));
vi.mock("@/lib/settings/update", () => settings);

const reconcile = vi.hoisted(() => ({ ensureGithubSource: vi.fn() }));
vi.mock("@/lib/github/reconcile", () => reconcile);

const app = vi.hoisted(() => ({
  githubInstallationForOwner: vi.fn(),
  mintGithubInstallationToken: vi.fn(),
  readGithubAppSummary: vi.fn(),
  readGithubAppSummaryFresh: vi.fn(),
  readGithubUserAccess: vi.fn(),
}));
vi.mock("@/lib/github/app", () => app);

const credentials = vi.hoisted(() => ({
  GITHUB_CLI_HOSTS_FILE: ".config/gh/hosts.yml",
  writeGithubCredentialFile: vi.fn(),
}));
vi.mock("@/lib/github/credentials", () => credentials);

const sandboxEnv = vi.hoisted(() => ({ resolveSandboxEnvVar: vi.fn() }));
vi.mock("@/lib/sandbox/env", () => sandboxEnv);

const redis = vi.hoisted(() => {
  const store = new Map<string, string>();
  return {
    store,
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    set: vi.fn(async (key: string, value: string) => {
      store.set(key, value);
      return "OK";
    }),
  };
});
vi.mock("@/lib/redis", () => ({ getRedis: () => redis }));

const client = vi.hoisted(() => ({ readRepositoryIdentity: vi.fn() }));
vi.mock("@/lib/github/app-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/github/app-client")>()),
  readRepositoryIdentity: client.readRepositoryIdentity,
}));

import {
  repositoryFromRemote,
  resolveGithubChatEnv,
  resolveGithubCommandEnv,
} from "@/lib/github/env";

/** The warning that explains a push GitHub will refuse. */
const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

// ─── Fixtures ───────────────────────────────────────────────────────────────

const USER = "user-1";
const SESSION = "session-1";

function installation(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    rowId: "row-1",
    installationId: "1234",
    accountLogin: "Acme",
    accountType: "Organization",
    repositorySelection: "selected",
    repositories: ["saale"],
    suspended: false,
    ...overrides,
  };
}

function coderSession(originUrl: string | null) {
  return {
    id: SESSION,
    projectId: "project-1",
    project: {
      id: "project-1",
      name: "Saale",
      slug: "saale",
      repoPath: "projects/saale",
      chatMode: "worktree",
      originUrl,
    },
    coderWorktree: {
      path: "worktrees/saale/chat",
      branch: "wt/x",
      baseSha: "abc",
      status: "ready",
    },
  };
}

/** Run a resolver with the account's stored source and the instance's precedence. */
async function withSources<T>(
  source: string,
  run: () => Promise<T>,
  precedence: "app" | "variable" = "app",
): Promise<T> {
  settings.ensureUserSettings.mockResolvedValue({ githubSource: source });
  settings.ensureAdminSettings.mockResolvedValue({ githubTokenPrecedence: precedence });
  return run();
}

beforeEach(() => {
  for (const fn of [
    coder.loadCoderSession,
    git.runGit,
    app.githubInstallationForOwner,
    app.mintGithubInstallationToken,
    app.readGithubAppSummary,
    app.readGithubAppSummaryFresh,
    app.readGithubUserAccess,
    client.readRepositoryIdentity,
    credentials.writeGithubCredentialFile,
    sandboxEnv.resolveSandboxEnvVar,
    reconcile.ensureGithubSource,
  ]) {
    fn.mockReset();
  }
  redis.store.clear();
  redis.get.mockClear();
  redis.set.mockClear();
  settings.ensureUserSettings.mockResolvedValue({ githubSource: "app" });
  settings.ensureAdminSettings.mockResolvedValue({ githubTokenPrecedence: "app" });
  reconcile.ensureGithubSource.mockResolvedValue(undefined);
  coder.loadCoderSession.mockResolvedValue(coderSession("https://github.com/acme/saale.git"));
  // No origin by default, so the project row answers and existing tests keep
  // their meaning.
  git.runGit.mockResolvedValue({ exitCode: 1, stdout: "", stderr: "" });
  app.githubInstallationForOwner.mockResolvedValue(installation());
  app.readGithubAppSummaryFresh.mockResolvedValue(null);
  app.readGithubAppSummary.mockResolvedValue({
    permissions: {
      contents: "write",
      pull_requests: "write",
      workflows: "write",
      actions: "read",
      checks: "read",
      metadata: "read",
    },
  });
  app.mintGithubInstallationToken.mockResolvedValue({
    token: "ghs_one_repo",
    expiresAt: new Date(Date.now() + 60 * 60_000),
  });
  app.readGithubUserAccess.mockResolvedValue({ accessToken: "ghu_person", login: "Blumlaut" });
  client.readRepositoryIdentity.mockImplementation(
    async (_token: string, repository: { owner: string; repository: string }) => repository,
  );
  credentials.writeGithubCredentialFile.mockResolvedValue(undefined);
  sandboxEnv.resolveSandboxEnvVar.mockResolvedValue(null);
});

// ─── Reading the repository out of a remote ─────────────────────────────────

describe("repositoryFromRemote", () => {
  it("reads the owner and name from every spelling GitHub uses", () => {
    expect(repositoryFromRemote("https://github.com/acme/saale.git")).toEqual({
      owner: "acme",
      repository: "saale",
    });
    expect(repositoryFromRemote("git@github.com:acme/saale.git")).toEqual({
      owner: "acme",
      repository: "saale",
    });
  });

  it("ignores anything that is not a GitHub repository", () => {
    expect(repositoryFromRemote(null)).toBeNull();
    expect(repositoryFromRemote("")).toBeNull();
    expect(repositoryFromRemote("https://gitlab.com/acme/saale.git")).toBeNull();
    expect(repositoryFromRemote("https://github.com/acme")).toBeNull();
    expect(repositoryFromRemote("file:///srv/git/saale.git")).toBeNull();
  });
});

// ─── The token a chat's commands carry ──────────────────────────────────────

describe("resolveGithubChatEnv", () => {
  it("mints the installation's token for the chat's repository owner", async () => {
    const answer = await resolveGithubChatEnv(USER, SESSION);

    expect(app.mintGithubInstallationToken).toHaveBeenCalledWith({
      userId: USER,
      installationId: "row-1",
      scope: {
        permissions: {
          contents: "write",
          pull_requests: "write",
          workflows: "write",
          actions: "read",
          checks: "read",
        },
      },
    });
    // The marker tells the workspace's `gh` shim the chat carries the app's
    // token, so a command that creates something acts as the person instead.
    expect(answer).toEqual({
      env: { GH_TOKEN: "ghs_one_repo", SAALE_GITHUB_SCOPED_TOKEN: "1" },
      stripOwnToken: true,
    });
  });

  it("follows the checkout's remote when the project row is stale", async () => {
    // A repository that moved owner or org keeps its old project row; the push
    // goes to the checkout's remote, so the credential has to as well.
    coder.loadCoderSession.mockResolvedValue(coderSession("https://github.com/oldorg/saale.git"));
    git.runGit.mockResolvedValue({
      exitCode: 0,
      stdout: "https://github.com/saale-app/saale.git\n",
      stderr: "",
    });

    await resolveGithubChatEnv(USER, SESSION);

    expect(git.runGit).toHaveBeenCalledWith(
      USER,
      expect.objectContaining({ cwd: "worktrees/saale/chat", allowFailure: true }),
    );
    expect(app.githubInstallationForOwner).toHaveBeenCalledWith(USER, "saale-app");
  });

  it("asks for the owner GitHub reports when the checkout names an old one", async () => {
    // A transfer keeps the old remote URL and git redirects over it, so the
    // installation has to come from the owner the repository has now.
    coder.loadCoderSession.mockResolvedValue(
      coderSession("https://github.com/blumlaut/attrition.git"),
    );
    client.readRepositoryIdentity.mockResolvedValue({
      owner: "blancpaw",
      repository: "attrition",
    });

    await resolveGithubChatEnv(USER, SESSION);

    expect(app.githubInstallationForOwner).toHaveBeenCalledWith(USER, "blancpaw");
  });

  it("falls back to the project row when the checkout has no GitHub remote", async () => {
    git.runGit.mockResolvedValue({
      exitCode: 0,
      stdout: "https://gitlab.com/acme/saale.git\n",
      stderr: "",
    });

    await resolveGithubChatEnv(USER, SESSION);

    expect(app.githubInstallationForOwner).toHaveBeenCalledWith(USER, "acme");
  });

  it("matches the account name case-insensitively", async () => {
    coder.loadCoderSession.mockResolvedValue(coderSession("git@github.com:acme/saale.git"));

    await resolveGithubChatEnv(USER, SESSION);

    expect(app.githubInstallationForOwner).toHaveBeenCalledWith(USER, "acme");
  });

  it("hands the plain chat the person's own authorization", async () => {
    coder.loadCoderSession.mockResolvedValue(null);

    const answer = await resolveGithubChatEnv(USER, SESSION);

    expect(answer).toEqual({ env: { GH_TOKEN: "ghu_person" }, stripOwnToken: true });
    expect(app.mintGithubInstallationToken).not.toHaveBeenCalled();
  });

  it("hands a project with no GitHub remote the person's own authorization", async () => {
    coder.loadCoderSession.mockResolvedValue(coderSession("https://gitlab.com/acme/saale.git"));

    const answer = await resolveGithubChatEnv(USER, SESSION);

    expect(answer.env).toEqual({ GH_TOKEN: "ghu_person" });
  });

  it("carries nothing while the CLI is the source", async () => {
    const answer = await withSources("cli", () => resolveGithubChatEnv(USER, SESSION));

    expect(answer).toEqual({ env: {}, stripOwnToken: false });
    expect(app.mintGithubInstallationToken).not.toHaveBeenCalled();
  });

  it("still hands the installation's token for a repository it does not cover", async () => {
    coder.loadCoderSession.mockResolvedValue(coderSession("https://github.com/acme/other.git"));

    const answer = await resolveGithubChatEnv(USER, SESSION);

    // The chat works in `acme/other`, which is not approved: GitHub refuses a
    // push there, while the rest of the installation stays reachable.
    expect(answer.env).toEqual({ GH_TOKEN: "ghs_one_repo", SAALE_GITHUB_SCOPED_TOKEN: "1" });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("does not cover other"));
  });

  it("carries no credential when the account has no installation for that owner", async () => {
    app.githubInstallationForOwner.mockResolvedValue(null);

    const answer = await resolveGithubChatEnv(USER, SESSION);

    expect(answer.env.GH_TOKEN).toBeUndefined();
    expect(answer.env).toEqual(expect.objectContaining({ GIT_TERMINAL_PROMPT: "0" }));
    expect(answer.env.SAALE_NO_GITHUB_CREDENTIAL).toBe("1");
    expect(answer.stripOwnToken).toBe(true);
    expect(app.mintGithubInstallationToken).not.toHaveBeenCalled();
  });

  it("carries no credential when the mint is refused", async () => {
    app.mintGithubInstallationToken.mockRejectedValue(
      new Error("That GitHub installation is suspended."),
    );

    const answer = await resolveGithubChatEnv(USER, SESSION);

    expect(answer.env.GH_TOKEN).toBeUndefined();
    expect(answer.env).toEqual(expect.objectContaining({ GIT_TERMINAL_PROMPT: "0" }));
  });

  it("lets the account's own variable win when the instance prefers it", async () => {
    const answer = await withSources(
      "app",
      () => resolveGithubChatEnv(USER, SESSION, { GH_TOKEN: "ghp_own" }),
      "variable",
    );

    expect(answer).toEqual({ env: {}, stripOwnToken: false });
    expect(app.mintGithubInstallationToken).not.toHaveBeenCalled();
  });

  it("answers with the app when the instance prefers the variable and the account has none", async () => {
    const answer = await withSources(
      "app",
      () => resolveGithubChatEnv(USER, SESSION, {}),
      "variable",
    );

    expect(answer.env).toEqual({ GH_TOKEN: "ghs_one_repo", SAALE_GITHUB_SCOPED_TOKEN: "1" });
  });

  it("keeps the account's own variable when the app has no token to give", async () => {
    coder.loadCoderSession.mockResolvedValue(null);
    app.readGithubUserAccess.mockResolvedValue(null);

    const answer = await resolveGithubChatEnv(USER, SESSION, { GH_TOKEN: "ghp_own" });

    expect(answer).toEqual({ env: {}, stripOwnToken: false });
  });
});

describe("resolveGithubChatEnv for a member's run in the owner's workspace", () => {
  const OWNER = "owner-1";
  const MEMBER = "member-1";

  it("uses the member's own variable and resets the workspace's git helpers", async () => {
    const answer = await withSources("cli", () =>
      resolveGithubChatEnv(MEMBER, SESSION, { GH_TOKEN: "ghp_member" }, { sessionOwnerId: OWNER }),
    );

    expect(answer.stripOwnToken).toBe(true);
    expect(answer.env.GH_TOKEN).toBe("ghp_member");
    expect(answer.env.GIT_CONFIG_COUNT).toBe("2");
    expect(answer.env.GIT_CONFIG_VALUE_0).toBe("");
    expect(answer.env.GIT_CONFIG_VALUE_1).toContain("$GH_TOKEN");
    expect(answer.env.SAALE_NO_GITHUB_CREDENTIAL).toBeUndefined();
    expect(app.githubInstallationForOwner).not.toHaveBeenCalled();
  });

  it("uses the app's authorization for the member rather than an installation", async () => {
    app.readGithubUserAccess.mockResolvedValue({ accessToken: "ghu_member", login: "member" });

    const answer = await withSources("app", () =>
      resolveGithubChatEnv(MEMBER, SESSION, {}, { sessionOwnerId: OWNER }),
    );

    expect(answer.env.GH_TOKEN).toBe("ghu_member");
    expect(app.readGithubUserAccess).toHaveBeenCalledWith(MEMBER);
    expect(app.githubInstallationForOwner).not.toHaveBeenCalled();
    expect(app.mintGithubInstallationToken).not.toHaveBeenCalled();
  });

  it("carries no credential and disables the workspace's readers when the member has none", async () => {
    app.readGithubUserAccess.mockResolvedValue(null);
    sandboxEnv.resolveSandboxEnvVar.mockResolvedValue(null);

    const answer = await withSources("app", () =>
      resolveGithubChatEnv(MEMBER, SESSION, {}, { sessionOwnerId: OWNER }),
    );

    expect(answer.env.GH_TOKEN).toBeUndefined();
    expect(answer.env.SAALE_NO_GITHUB_CREDENTIAL).toBe("1");
    expect(answer.env.GIT_TERMINAL_PROMPT).toBe("0");
    expect(answer.stripOwnToken).toBe(true);
  });
});

// ─── The token server-side commands carry ───────────────────────────────────

describe("resolveGithubCommandEnv", () => {
  it("uses the person's authorization while the app is the source", async () => {
    expect(await resolveGithubCommandEnv(USER)).toEqual({ GH_TOKEN: "ghu_person" });
    expect(credentials.writeGithubCredentialFile).toHaveBeenCalledWith(USER, "ghu_person");
  });

  it("uses the account's own variable when the instance prefers it", async () => {
    sandboxEnv.resolveSandboxEnvVar.mockResolvedValue("ghp_own");

    const env = await withSources("app", () => resolveGithubCommandEnv(USER), "variable");

    expect(env).toEqual({ GH_TOKEN: "ghp_own" });
  });
});
