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
import { getRedis } from "@/lib/redis";
import { resolveSandboxEnvVar } from "@/lib/sandbox/env";
import {
  githubInstallationForOwner,
  mintGithubInstallationToken,
  readGithubAppSummary,
  readGithubAppSummaryFresh,
  readGithubUserAccess,
} from "./app";
import { GithubApiError, readRepositoryIdentity } from "./app-client";
import { GITHUB_CLI_HOSTS_FILE, writeGithubCredentialFile } from "./credentials";
import { readGithubTokenPrecedence, readStoredGithubSource } from "./policy";
import { GITHUB_HOST, sameGithubAppPermissions, trimGithubAppPermissions } from "./shared";

/** How long one fresh `GET /app` is trusted, instance-wide. */
const PERMISSIONS_RECHECK_SECONDS = 300;
const PERMISSIONS_RECHECK_KEY = "github-app-permissions-recheck";

/** How long one repository's current owner and name are trusted, instance-wide. */
const REPOSITORY_IDENTITY_SECONDS = 3600;
const REPOSITORY_IDENTITY_PREFIX = "github-repo-identity";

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
  actions: "read",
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
  const current = await resolveRepositoryIdentity(userId, repository);
  const installation = await githubInstallationForOwner(userId, current.owner);
  if (!installation) {
    console.warn(
      `No GitHub installation of ${userId} covers ${current.owner}, so commands carry no GitHub credential.`,
    );
    return null;
  }

  // A repository the installation does not cover is not in the token either, so
  // the call still gets a working credential for the rest of the installation:
  // the warning is what explains the refusal GitHub answers on this one.
  const covered = installation.repositories;
  if (
    current.repository &&
    installation.repositorySelection === "selected" &&
    covered &&
    !covered.includes(current.repository)
  ) {
    console.warn(
      `The GitHub installation for ${current.owner} does not cover ${current.repository}. Commands carry the installation's token, which reaches the rest of it.`,
    );
  }

  // Ask only for what the app holds: a mint naming a permission the app was not
  // registered with is refused as a whole, and that costs the chat its whole
  // credential. A stored set that does not cover the ask is re-read once, which
  // also refreshes the row for the commands after this one.
  let { permissions, dropped } = trimGithubAppPermissions(
    GITHUB_CHAT_PERMISSIONS,
    await readHeldPermissions(),
  );
  if (dropped.length > 0) {
    const fresh = await readFreshHeldPermissions();
    const refreshed = fresh ? trimGithubAppPermissions(GITHUB_CHAT_PERMISSIONS, fresh) : null;
    if (refreshed && !sameGithubAppPermissions(refreshed.permissions, permissions)) {
      ({ permissions, dropped } = refreshed);
    }
  }
  for (const name of dropped) {
    console.warn(`The GitHub App holds no ${name} permission, so a chat's token goes without it.`);
  }
  if (Object.keys(permissions).length === 0) {
    console.warn(
      `The GitHub App holds none of the chat's permissions, so commands carry no credential for ${repository.owner}.`,
    );
    return null;
  }

  const mintToken = (ask: Readonly<Record<string, "read" | "write">>) =>
    mintGithubInstallationToken({
      userId,
      installationId: installation.rowId,
      scope: { permissions: ask },
    });

  try {
    const minted = await mintToken(permissions);
    return { token: minted.token, kind: "app-installation" };
  } catch (err) {
    // 422: the stored set claims a permission the app no longer holds. Retry
    // once with what it holds now; with no narrower set the chat carries no
    // credential rather than a wider one.
    const refused = err instanceof GithubApiError && err.status === 422;
    if (!refused) {
      // A refused mint leaves nothing narrower to use, and the workspace's own
      // credential would reach more than the call is allowed.
      console.error(`Failed to mint a GitHub token for ${repository.owner}:`, err);
      return null;
    }
    const fresh = await readFreshHeldPermissions();
    const current = fresh ? trimGithubAppPermissions(GITHUB_CHAT_PERMISSIONS, fresh) : null;
    if (
      !current ||
      Object.keys(current.permissions).length === 0 ||
      sameGithubAppPermissions(current.permissions, permissions)
    ) {
      console.error(`Failed to mint a GitHub token for ${repository.owner}:`, err);
      return null;
    }
    try {
      const minted = await mintToken(current.permissions);
      console.warn(
        `The GitHub App no longer holds every permission the stored set claimed, so the token for ${repository.owner} goes without the rest.`,
      );
      return { token: minted.token, kind: "app-installation" };
    } catch (retryErr) {
      console.error(
        `Failed to mint a GitHub token for ${repository.owner} with the app's current permissions:`,
        retryErr,
      );
      return null;
    }
  }
}

/**
 * The owner and name the repository has today, following a move or a rename.
 *
 * A checkout keeps the remote URL it was cloned with and GitHub redirects git
 * over an old owner, so the remote alone names an account the repository has
 * left and its installation no longer covers it. The person's own authorization
 * sees the name GitHub reports now; without one the anchor is used as it is.
 */
async function resolveRepositoryIdentity(
  userId: string,
  repository: { owner: string; repository?: string | undefined },
): Promise<{ owner: string; repository?: string | undefined }> {
  if (!repository.repository) return repository;

  const key = `${REPOSITORY_IDENTITY_PREFIX}:${repository.owner.toLowerCase()}/${repository.repository.toLowerCase()}`;
  const redis = getRedis();
  const cached = await redis.get(key).catch((err: unknown) => {
    console.error(`Failed to read the cached GitHub identity of ${key}:`, err);
    return null;
  });
  if (cached) {
    try {
      const parsed = JSON.parse(cached) as { owner?: unknown; repository?: unknown };
      if (typeof parsed.owner === "string" && typeof parsed.repository === "string") {
        return { owner: parsed.owner, repository: parsed.repository };
      }
    } catch (err) {
      console.error(`Failed to read the cached GitHub identity of ${key}:`, err);
    }
  }

  const access = await readGithubUserAccess(userId).catch((err: unknown) => {
    console.error(`Failed to read the GitHub authorization of ${userId} for ${key}:`, err);
    return null;
  });
  if (!access) return repository;

  const identity = await readRepositoryIdentity(access.accessToken, {
    owner: repository.owner,
    repository: repository.repository,
  }).catch((err: unknown) => {
    console.error(`Failed to read the current name of ${key}:`, err);
    return null;
  });
  if (!identity) return repository;

  await redis
    .set(key, JSON.stringify(identity), "EX", REPOSITORY_IDENTITY_SECONDS)
    .catch((err: unknown) => {
      console.error(`Failed to cache the GitHub identity of ${key}:`, err);
    });
  if (identity.owner !== repository.owner || identity.repository !== repository.repository) {
    console.warn(
      `The GitHub repository ${repository.owner}/${repository.repository} is now ${identity.owner}/${identity.repository}.`,
    );
  }
  return identity;
}

/** The app's permissions from the stored row, or null when never read. */
async function readHeldPermissions(): Promise<Record<string, string> | null> {
  return readGithubAppSummary()
    .then((summary) => summary?.permissions ?? null)
    .catch((err: unknown) => {
      console.error("Failed to read the GitHub App's permissions:", err);
      return null;
    });
}

/**
 * The app's permissions as GitHub has them now, refreshing the stored row on the
 * way — at most once per window, because a chat asks with every command and an
 * app that really lacks a permission must not turn each into a `GET /app`.
 */
async function readFreshHeldPermissions(): Promise<Record<string, string> | null> {
  const claimed = await getRedis()
    .set(PERMISSIONS_RECHECK_KEY, "1", "EX", PERMISSIONS_RECHECK_SECONDS, "NX")
    .catch((err: unknown) => {
      console.error("Failed to claim a GitHub App permissions re-check:", err);
      // Redis down: still read, one call is cheap.
      return "OK";
    });
  if (claimed !== "OK") return null;

  return readGithubAppSummaryFresh()
    .then((summary) => summary?.permissions ?? null)
    .catch((err: unknown) => {
      console.error("Failed to re-read the GitHub App's permissions:", err);
      return null;
    });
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
