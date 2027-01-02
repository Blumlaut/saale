import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/**
 * The one credential resolver.
 *
 * What it answers follows the account's source and the instance's precedence
 * rule, and a repository anchor is a ceiling: a repository with no covering
 * installation gets nothing rather than the wider token the person authorized.
 */

const settings = vi.hoisted(() => ({
  ensureUserSettings: vi.fn(),
  ensureAdminSettings: vi.fn(),
}));
vi.mock("@/lib/settings/update", () => settings);

const app = vi.hoisted(() => ({
  githubInstallationForOwner: vi.fn(),
  mintGithubInstallationToken: vi.fn(),
  readGithubAppSummary: vi.fn(),
  readGithubAppSummaryFresh: vi.fn(),
  readGithubUserAccess: vi.fn(),
}));
vi.mock("@/lib/github/app", () => app);

const redis = vi.hoisted(() => {
  const store = new Map<string, string>();
  return {
    store,
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    set: vi.fn(async (key: string, value: string, ...args: unknown[]) => {
      if (args.includes("NX") && store.has(key)) return null;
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

const files = vi.hoisted(() => ({ writeGithubCredentialFile: vi.fn() }));
vi.mock("@/lib/github/credentials", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/github/credentials")>()),
  writeGithubCredentialFile: files.writeGithubCredentialFile,
}));

const sandboxEnv = vi.hoisted(() => ({ resolveSandboxEnvVar: vi.fn() }));
vi.mock("@/lib/sandbox/env", () => sandboxEnv);

import { readGithubCliToken, resolveGithubAccess } from "@/lib/github/access";
import { GITHUB_CLI_HOSTS_FILE } from "@/lib/github/credentials";
import { userIdentity } from "@/lib/sandbox/identity";

const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
const USER = "user-1";

function installation(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    rowId: "row-1",
    installationId: "1234",
    accountLogin: "Blumlaut",
    accountType: "User",
    repositorySelection: "all",
    repositories: null,
    suspended: false,
    ...overrides,
  };
}

/** Run a read with the source and precedence the account and instance hold. */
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
    app.githubInstallationForOwner,
    app.mintGithubInstallationToken,
    app.readGithubAppSummary,
    app.readGithubAppSummaryFresh,
    app.readGithubUserAccess,
    client.readRepositoryIdentity,
    files.writeGithubCredentialFile,
    sandboxEnv.resolveSandboxEnvVar,
  ]) {
    fn.mockReset();
  }
  redis.store.clear();
  redis.get.mockClear();
  redis.set.mockClear();
  warn.mockClear();
  settings.ensureUserSettings.mockResolvedValue({ githubSource: "app" });
  settings.ensureAdminSettings.mockResolvedValue({ githubTokenPrecedence: "app" });
  app.githubInstallationForOwner.mockResolvedValue(installation());
  app.mintGithubInstallationToken.mockResolvedValue({
    token: "ghs_install",
    expiresAt: new Date(Date.now() + 60 * 60_000),
  });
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
  app.readGithubUserAccess.mockResolvedValue({ accessToken: "ghu_person", login: "Blumlaut" });
  client.readRepositoryIdentity.mockImplementation(
    async (_token: string, repository: { owner: string; repository: string }) => repository,
  );
  files.writeGithubCredentialFile.mockResolvedValue(undefined);
  sandboxEnv.resolveSandboxEnvVar.mockResolvedValue(null);
});

describe("resolveGithubAccess with the app as the source", () => {
  it("uses the installation of the repository's owner", async () => {
    const access = await resolveGithubAccess(USER, {
      repository: { owner: "Blumlaut", repository: "saale" },
    });

    expect(access).toEqual({ token: "ghs_install", kind: "app-installation" });
    expect(app.mintGithubInstallationToken).toHaveBeenCalledWith({
      userId: USER,
      installationId: "row-1",
      scope: { permissions: expect.objectContaining({ contents: "write" }) },
    });
  });

  it("uses the installation of the owner the repository moved to", async () => {
    client.readRepositoryIdentity.mockResolvedValue({ owner: "blancpaw", repository: "attrition" });

    const access = await resolveGithubAccess(USER, {
      repository: { owner: "blumlaut", repository: "attrition" },
    });

    expect(access).toEqual({ token: "ghs_install", kind: "app-installation" });
    expect(client.readRepositoryIdentity).toHaveBeenCalledWith("ghu_person", {
      owner: "blumlaut",
      repository: "attrition",
    });
    expect(app.githubInstallationForOwner).toHaveBeenCalledWith(USER, "blancpaw");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("is now blancpaw/attrition"));
  });

  it("checks coverage against the repository's current name", async () => {
    client.readRepositoryIdentity.mockResolvedValue({ owner: "acme", repository: "moved" });
    app.githubInstallationForOwner.mockResolvedValue(
      installation({ repositorySelection: "selected", repositories: ["saale"] }),
    );

    await resolveGithubAccess(USER, { repository: { owner: "old", repository: "saale" } });

    expect(warn).toHaveBeenCalledWith(expect.stringContaining("does not cover moved"));
  });

  it("keeps the anchor when GitHub will not name the repository", async () => {
    client.readRepositoryIdentity.mockRejectedValue(new Error("Not Found"));

    const access = await resolveGithubAccess(USER, {
      repository: { owner: "Blumlaut", repository: "attrition" },
    });

    expect(access).toEqual({ token: "ghs_install", kind: "app-installation" });
    expect(app.githubInstallationForOwner).toHaveBeenCalledWith(USER, "Blumlaut");
  });

  it("caches the repository's current name", async () => {
    client.readRepositoryIdentity.mockResolvedValue({ owner: "blancpaw", repository: "attrition" });

    await resolveGithubAccess(USER, { repository: { owner: "blumlaut", repository: "attrition" } });
    await resolveGithubAccess(USER, { repository: { owner: "blumlaut", repository: "attrition" } });

    expect(client.readRepositoryIdentity).toHaveBeenCalledTimes(1);
  });

  it("asks for every chat permission the app holds", async () => {
    const access = await resolveGithubAccess(USER, { repository: { owner: "Juli04" } });

    expect(access).toEqual({ token: "ghs_install", kind: "app-installation" });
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
  });

  it("leaves out a permission the app was not registered with instead of failing the mint", async () => {
    app.readGithubAppSummary.mockResolvedValue({
      permissions: {
        contents: "write",
        pull_requests: "write",
        actions: "read",
        checks: "read",
        metadata: "read",
      },
    });

    const access = await resolveGithubAccess(USER, { repository: { owner: "Juli04" } });

    expect(access).toEqual({ token: "ghs_install", kind: "app-installation" });
    expect(app.mintGithubInstallationToken).toHaveBeenCalledWith({
      userId: USER,
      installationId: "row-1",
      scope: {
        permissions: {
          contents: "write",
          pull_requests: "write",
          actions: "read",
          checks: "read",
        },
      },
    });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("holds no workflows permission"));
  });

  it("asks GitHub again when the stored permissions do not cover the chat's", async () => {
    app.readGithubAppSummary.mockResolvedValue({
      permissions: {
        contents: "write",
        pull_requests: "write",
        actions: "read",
        checks: "read",
        metadata: "read",
      },
    });
    app.readGithubAppSummaryFresh.mockResolvedValue({
      permissions: {
        contents: "write",
        pull_requests: "write",
        workflows: "write",
        actions: "read",
        checks: "read",
        metadata: "read",
      },
    });

    const access = await resolveGithubAccess(USER, { repository: { owner: "Juli04" } });

    expect(access).toEqual({ token: "ghs_install", kind: "app-installation" });
    expect(app.readGithubAppSummaryFresh).toHaveBeenCalledTimes(1);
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
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("holds no workflows permission"));
  });

  it("does not ask GitHub when the stored permissions already cover the chat's", async () => {
    await resolveGithubAccess(USER, { repository: { owner: "Juli04" } });

    expect(app.readGithubAppSummaryFresh).not.toHaveBeenCalled();
  });

  it("keeps the narrower set when GitHub confirms the app does not hold the permission", async () => {
    const withoutWorkflows = {
      contents: "write",
      pull_requests: "write",
      actions: "read",
      checks: "read",
      metadata: "read",
    };
    app.readGithubAppSummary.mockResolvedValue({ permissions: withoutWorkflows });
    app.readGithubAppSummaryFresh.mockResolvedValue({ permissions: withoutWorkflows });

    const access = await resolveGithubAccess(USER, { repository: { owner: "Juli04" } });

    expect(access).toEqual({ token: "ghs_install", kind: "app-installation" });
    expect(app.readGithubAppSummaryFresh).toHaveBeenCalledTimes(1);
    expect(app.mintGithubInstallationToken).toHaveBeenCalledWith({
      userId: USER,
      installationId: "row-1",
      scope: {
        permissions: {
          contents: "write",
          pull_requests: "write",
          actions: "read",
          checks: "read",
        },
      },
    });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("holds no workflows permission"));
  });

  it("asks GitHub at most once per window when the app really lacks a permission", async () => {
    const withoutWorkflows = {
      contents: "write",
      pull_requests: "write",
      actions: "read",
      checks: "read",
      metadata: "read",
    };
    app.readGithubAppSummary.mockResolvedValue({ permissions: withoutWorkflows });
    app.readGithubAppSummaryFresh.mockResolvedValue({ permissions: withoutWorkflows });

    await resolveGithubAccess(USER, { repository: { owner: "Juli04" } });
    await resolveGithubAccess(USER, { repository: { owner: "Juli04" } });

    expect(app.readGithubAppSummaryFresh).toHaveBeenCalledTimes(1);
  });

  it("mints a narrower token when GitHub refuses the stored set", async () => {
    const { GithubApiError } = await import("@/lib/github/app-client");
    app.mintGithubInstallationToken
      .mockRejectedValueOnce(new GithubApiError("Invalid permissions", 422))
      .mockResolvedValueOnce({
        token: "ghs_narrow",
        expiresAt: new Date(Date.now() + 60 * 60_000),
      });
    app.readGithubAppSummaryFresh.mockResolvedValue({
      permissions: {
        contents: "write",
        pull_requests: "write",
        actions: "read",
        checks: "read",
        metadata: "read",
      },
    });

    const access = await resolveGithubAccess(USER, { repository: { owner: "Juli04" } });

    expect(access).toEqual({ token: "ghs_narrow", kind: "app-installation" });
    expect(app.mintGithubInstallationToken).toHaveBeenCalledTimes(2);
    expect(app.mintGithubInstallationToken).toHaveBeenLastCalledWith({
      userId: USER,
      installationId: "row-1",
      scope: {
        permissions: {
          contents: "write",
          pull_requests: "write",
          actions: "read",
          checks: "read",
        },
      },
    });
  });

  it("gives nothing when GitHub refuses the mint and holds nothing narrower", async () => {
    const { GithubApiError } = await import("@/lib/github/app-client");
    app.mintGithubInstallationToken.mockRejectedValue(
      new GithubApiError("Invalid permissions", 422),
    );

    const access = await resolveGithubAccess(USER, { repository: { owner: "Juli04" } });

    expect(access).toBeNull();
    // Nothing narrower to try: the app holds what the stored set already asked for.
    expect(app.mintGithubInstallationToken).toHaveBeenCalledTimes(1);
  });

  it("gives nothing when the app holds none of the chat's permissions", async () => {
    app.readGithubAppSummary.mockResolvedValue({ permissions: { metadata: "read" } });

    const access = await resolveGithubAccess(USER, { repository: { owner: "Juli04" } });

    expect(access).toBeNull();
    expect(app.mintGithubInstallationToken).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("holds none of the chat's permissions"),
    );
  });

  it("asks for the full chat scope when the app's permissions were never read", async () => {
    app.readGithubAppSummary.mockResolvedValue(null);

    await resolveGithubAccess(USER, { repository: { owner: "Juli04" } });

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
  });

  it("uses the person's authorization when no repository anchors the call", async () => {
    const access = await resolveGithubAccess(USER);

    expect(access).toEqual({ token: "ghu_person", kind: "app-user" });
    expect(files.writeGithubCredentialFile).toHaveBeenCalledWith(USER, "ghu_person");
  });

  it("gives nothing for a repository with no covering installation", async () => {
    app.githubInstallationForOwner.mockResolvedValue(null);

    const access = await resolveGithubAccess(USER, { repository: { owner: "other" } });

    expect(access).toBeNull();
    expect(app.mintGithubInstallationToken).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("No GitHub installation"));
  });

  it("gives nothing when the installation refuses the mint", async () => {
    app.mintGithubInstallationToken.mockRejectedValue(new Error("suspended"));

    expect(await resolveGithubAccess(USER, { repository: { owner: "Blumlaut" } })).toBeNull();
  });

  it("uses the person's own authorization when the call is attributed to them", async () => {
    const access = await resolveGithubAccess(USER, {
      repository: { owner: "Blumlaut" },
      asUser: true,
    });

    expect(access).toEqual({ token: "ghu_person", kind: "app-user" });
    expect(app.mintGithubInstallationToken).not.toHaveBeenCalled();
  });

  it("keeps the authorization as a fallback when the app has nothing to give", async () => {
    app.githubInstallationForOwner.mockResolvedValue(null);
    sandboxEnv.resolveSandboxEnvVar.mockResolvedValue("ghp_own");

    const access = await resolveGithubAccess(USER, { repository: { owner: "other" } });

    expect(access).toEqual({ token: "ghp_own", kind: "variable" });
  });

  it("lets the account's own variable win when the instance prefers it", async () => {
    sandboxEnv.resolveSandboxEnvVar.mockResolvedValue("ghp_own");

    const access = await withSources("app", () => resolveGithubAccess(USER), "variable");

    expect(access).toEqual({ token: "ghp_own", kind: "variable" });
    expect(app.readGithubUserAccess).not.toHaveBeenCalled();
  });

  it("answers with the app when the instance prefers the variable and none is set", async () => {
    const access = await withSources(
      "app",
      () => resolveGithubAccess(USER, { ownEnv: {} }),
      "variable",
    );

    expect(access).toEqual({ token: "ghu_person", kind: "app-user" });
  });
});

describe("resolveGithubAccess with the CLI as the source", () => {
  it("uses the account's own GH_TOKEN variable", async () => {
    sandboxEnv.resolveSandboxEnvVar.mockResolvedValue("ghp_own");

    expect(await withSources("cli", () => resolveGithubAccess(USER))).toEqual({
      token: "ghp_own",
      kind: "variable",
    });
  });

  it("uses the token the workspace's gh login stored when the variable is absent", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "saale-gh-access-"));
    const original = process.env.SANDBOX_WORKSPACES_DIR;
    process.env.SANDBOX_WORKSPACES_DIR = dir;
    try {
      const hosts = path.join(dir, userIdentity(USER), GITHUB_CLI_HOSTS_FILE);
      await fs.mkdir(path.dirname(hosts), { recursive: true });
      await fs.writeFile(
        hosts,
        [
          "github.com:",
          "    users:",
          "        octocat:",
          "            oauth_token: gho_from_cli",
          "    git_protocol: https",
          "    oauth_token: gho_from_cli",
          "    user: octocat",
          "",
        ].join("\n"),
      );

      expect(await readGithubCliToken(USER)).toEqual({
        token: "gho_from_cli",
        login: "octocat",
      });
      expect(await withSources("cli", () => resolveGithubAccess(USER))).toEqual({
        token: "gho_from_cli",
        kind: "cli",
      });
    } finally {
      process.env.SANDBOX_WORKSPACES_DIR = original;
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("ignores a hosts file for another host", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "saale-gh-access-"));
    const original = process.env.SANDBOX_WORKSPACES_DIR;
    process.env.SANDBOX_WORKSPACES_DIR = dir;
    try {
      const hosts = path.join(dir, userIdentity(USER), GITHUB_CLI_HOSTS_FILE);
      await fs.mkdir(path.dirname(hosts), { recursive: true });
      await fs.writeFile(hosts, "ghe.example.com:\n    oauth_token: gho_other\n");

      expect(await readGithubCliToken(USER)).toBeNull();
      expect(await withSources("", () => resolveGithubAccess(USER))).toBeNull();
    } finally {
      process.env.SANDBOX_WORKSPACES_DIR = original;
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
