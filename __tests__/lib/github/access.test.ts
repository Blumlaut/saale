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
  readGithubUserAccess: vi.fn(),
}));
vi.mock("@/lib/github/app", () => app);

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
    app.readGithubUserAccess,
    files.writeGithubCredentialFile,
    sandboxEnv.resolveSandboxEnvVar,
  ]) {
    fn.mockReset();
  }
  settings.ensureUserSettings.mockResolvedValue({ githubSource: "app" });
  settings.ensureAdminSettings.mockResolvedValue({ githubTokenPrecedence: "app" });
  app.githubInstallationForOwner.mockResolvedValue(installation());
  app.mintGithubInstallationToken.mockResolvedValue({
    token: "ghs_install",
    expiresAt: new Date(Date.now() + 60 * 60_000),
  });
  app.readGithubUserAccess.mockResolvedValue({ accessToken: "ghu_person", login: "Blumlaut" });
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
