/**
 * The GitHub credential an account uses, decided in one place.
 *
 * Every caller that talks to GitHub — a chat's commands, the panel's git
 * actions, the REST queries and the attributed calls — asks here. The answer
 * follows what the account configured:
 *
 * - **app**: a repository-anchored call gets the installation that covers the
 *   repository's owner, minted at the chat's permissions; anything else gets the
 *   person's own authorization, refreshed on use. `admin.githubTokenPrecedence`
 *   lets the account's own `GH_TOKEN` variable win instead, and it answers when
 *   the app has no token to give.
 * - **cli** or unlinked: the account's own `GH_TOKEN` variable, else the token
 *   `gh auth login` left in the workspace's `~/.config/gh/hosts.yml`.
 */

import fs from "node:fs/promises";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { coderWorkspaceRoot } from "@/lib/coder/paths";
import { isNotFoundError } from "@/lib/files/errors";
import { resolveSandboxEnvVar } from "@/lib/sandbox/env";
import {
  githubInstallationForOwner,
  mintGithubInstallationToken,
  readGithubUserAccess,
} from "./app";
import { GITHUB_CLI_HOSTS_FILE, writeGithubCredentialFile } from "./credentials";
import { readGithubTokenPrecedence, readStoredGithubSource } from "./policy";
import { GITHUB_HOST } from "./shared";

/** What a credential is for, so a caller can tell them apart in logs and tests. */
export type GithubAccessKind = "app-installation" | "app-user" | "cli" | "variable";

export interface GithubAccess {
  token: string;
  kind: GithubAccessKind;
}

export interface GithubAccessOptions {
  /**
   * The repository the caller works in. Its owner's installation is the
   * ceiling, and a repository with no covering installation gets no credential
   * at all rather than the wider one the account authorized.
   */
  repository?: { owner: string; repository?: string | undefined } | undefined;
  /** The account's own sandbox variables, when the caller already read them. */
  ownEnv?: Record<string, string> | undefined;
  /** The connected person's own authorization, for calls attributed to them. */
  asUser?: boolean | undefined;
}

/** What a command inside a coder chat may do on the installation's repositories. */
export const GITHUB_CHAT_PERMISSIONS = {
  contents: "write",
  pull_requests: "write",
  workflows: "write",
  checks: "read",
} as const;

/** The `GH_TOKEN` the account keeps in its sandbox variables, when it has one. */
export async function readOwnGithubToken(
  userId: string,
  ownEnv?: Record<string, string>,
): Promise<string | null> {
  if (ownEnv?.GH_TOKEN) return ownEnv.GH_TOKEN;
  return resolveSandboxEnvVar(userId, "GH_TOKEN").catch((err: unknown) => {
    console.error(`Failed to read the GitHub token variable of ${userId}:`, err);
    return null;
  });
}

/**
 * The credential one call should use, or null when the account has none for it.
 *
 * A `repository` is a statement about what the call may reach: with the app as
 * the source, no covering installation means no token, because the person's own
 * authorization would reach more than the chat is allowed.
 */
export async function resolveGithubAccess(
  userId: string,
  options: GithubAccessOptions = {},
): Promise<GithubAccess | null> {
  const [source, precedence] = await Promise.all([
    readStoredGithubSource(userId),
    readGithubTokenPrecedence(),
  ]);
  const own = await readOwnGithubToken(userId, options.ownEnv);

  if (source === "app") {
    if (precedence === "variable" && own) return { token: own, kind: "variable" };
    const app = await resolveAppAccess(userId, options);
    if (app) return app;
    return own ? { token: own, kind: "variable" } : null;
  }

  if (own) return { token: own, kind: "variable" };
  const cli = await readGithubCliToken(userId);
  return cli ? { token: cli.token, kind: "cli" } : null;
}

/** The app's own answer: an installation's when a repository anchors the call. */
async function resolveAppAccess(
  userId: string,
  options: GithubAccessOptions,
): Promise<GithubAccess | null> {
  if (!options.asUser && options.repository) {
    return resolveInstallationToken(userId, options.repository);
  }

  const access = await readGithubUserAccess(userId).catch((err: unknown) => {
    console.error(`Failed to read the GitHub authorization of ${userId}:`, err);
    return null;
  });
  if (!access) return null;

  // The shim and the git helper read the token file for commands with no
  // `GH_TOKEN` of their own, so a refreshed token has to land there too.
  await writeGithubCredentialFile(userId, access.accessToken).catch((err: unknown) => {
    console.error(`Failed to refresh the GitHub credential file of ${userId}:`, err);
  });
  return { token: access.accessToken, kind: "app-user" };
}

/** An installation token for the owner of the repository the call works in. */
async function resolveInstallationToken(
  userId: string,
  repository: { owner: string; repository?: string | undefined },
): Promise<GithubAccess | null> {
  const installation = await githubInstallationForOwner(userId, repository.owner);
  if (!installation) {
    console.warn(
      `No GitHub installation of ${userId} covers ${repository.owner}, so commands carry no GitHub credential.`,
    );
    return null;
  }

  // A repository the installation does not cover is not in the token either, so
  // the call still gets a working credential for the rest of the installation:
  // the warning is what explains the refusal GitHub answers on this one.
  const covered = installation.repositories;
  if (
    repository.repository &&
    installation.repositorySelection === "selected" &&
    covered &&
    !covered.includes(repository.repository)
  ) {
    console.warn(
      `The GitHub installation for ${repository.owner} does not cover ${repository.repository}. Commands carry the installation's token, which reaches the rest of it.`,
    );
  }

  try {
    const minted = await mintGithubInstallationToken({
      userId,
      installationId: installation.rowId,
      scope: { permissions: GITHUB_CHAT_PERMISSIONS },
    });
    return { token: minted.token, kind: "app-installation" };
  } catch (err) {
    // A refused mint leaves nothing narrower to use, and the workspace's own
    // credential would reach more than the call is allowed.
    console.error(`Failed to mint a GitHub token for ${repository.owner}:`, err);
    return null;
  }
}

/**
 * The token `gh auth login` left in the workspace, for the calls that run in
 * the app process.
 *
 * A CLI login lives in the workspace's `~/.config/gh/hosts.yml`, which the app
 * reads from the same volume. The CLI source is what the account picked, so the
 * issue rail and the REST reads answer with its rate limit instead of going out
 * anonymous.
 */
export async function readGithubCliToken(
  userId: string,
): Promise<{ token: string; login: string | null } | null> {
  const file = path.join(coderWorkspaceRoot(userId), GITHUB_CLI_HOSTS_FILE);
  const body = await fs.readFile(file, "utf8").catch((err: unknown) => {
    if (!isNotFoundError(err)) {
      console.error(`Failed to read the GitHub CLI hosts file of ${userId}:`, err);
    }
    return null;
  });
  if (!body) return null;

  let parsed: unknown;
  try {
    parsed = parseYaml(body);
  } catch (err) {
    console.error(`Failed to parse the GitHub CLI hosts file of ${userId}:`, err);
    return null;
  }

  const host = (parsed as Record<string, unknown> | null)?.[GITHUB_HOST];
  if (!host || typeof host !== "object") return null;
  const entry = host as Record<string, unknown>;
  const token = typeof entry.oauth_token === "string" ? entry.oauth_token.trim() : "";
  if (!token) return null;
  const login = typeof entry.user === "string" ? entry.user.trim() || null : null;
  return { token, login };
}
