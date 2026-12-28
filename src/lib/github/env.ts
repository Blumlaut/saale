/**
 * The GitHub variables a command carries, worked out from the source.
 *
 * A coder chat's commands carry the installation token of the repository the
 * chat works in, minted at the chat's permissions. Every other chat carries the
 * person's own authorization while the app is the source, so `gh` and `git`
 * work wherever the app is installed. The CLI source and an unlinked account
 * get nothing added: the workspace's own login and the account's `GH_TOKEN`
 * variable already answer there.
 *
 * What a chat's commands create on GitHub is authored by the person, not by the
 * app: the workspace's `gh` shim reads the token file for those commands.
 *
 * Server-side commands (the panel's git actions, the pull request commands, the
 * issue queries) resolve a token through the same access module, so both sides
 * agree on one credential.
 */

import { loadCoderSession } from "@/lib/coder/changes";
import { runGit } from "@/lib/coder/git";
import { githubRepoFromRemote } from "@/lib/coder/remote-url";
import { readGithubUserAccess } from "./app";
import { readOwnGithubToken, resolveGithubAccess } from "./access";
import { writeGithubCredentialFile } from "./credentials";
import { credentialPolicyFor, readGithubTokenPrecedence, readStoredGithubSource } from "./policy";
import { resolveSandboxEnv } from "@/lib/sandbox/env";
import { ensureGithubSource } from "./reconcile";

/** What a chat command's GitHub environment comes to. */
export interface GithubChatEnv {
  /** Variables to add or override for the command. */
  env: Record<string, string>;
  /** The account's own `GH_TOKEN` has to be removed: the app owns the credential. */
  stripOwnToken: boolean;
}

/** The owner and repository a remote names, or null for anything else. */
export function repositoryFromRemote(remoteUrl: string | null): {
  owner: string;
  repository: string;
} | null {
  const repo = githubRepoFromRemote(remoteUrl);
  return repo ? { owner: repo.owner, repository: repo.name } : null;
}

/**
 * What an uncovered repository means for a command: no credential at all.
 *
 * Setting `GH_TOKEN` is not the only way the workspace answers — the `git`
 * credential helper and the `gh` shim read a token file that holds the account's
 * own, wide token. Leaving `GH_TOKEN` out would therefore fall back to *more*
 * access than the chat is allowed, so both readers are switched off for this
 * command: the helper list is reset and git is told not to ask, and the shim
 * exits on `SAALE_NO_GITHUB_CREDENTIAL`. A push then fails with "could not read
 * Username" and `gh` says why, instead of quietly widening.
 */
export const NO_CREDENTIAL_ENV: Record<string, string> = {
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "credential.helper",
  GIT_CONFIG_VALUE_0: "",
  GIT_TERMINAL_PROMPT: "0",
  // The other reader of the same token file: the `gh` shim on the sandbox PATH.
  SAALE_NO_GITHUB_CREDENTIAL: "1",
};

/**
 * A git credential helper that answers from `GH_TOKEN`.
 *
 * The helper form (`!`) is read as a shell snippet by git, so the token is
 * expanded when the helper runs and never appears on a command line.
 */
export const GIT_CREDENTIAL_HELPER =
  '!f() { echo "username=x-access-token"; echo "password=$GH_TOKEN"; }; f';

/** The `-c` arguments that make git use only the command's own token. */
export function gitCredentialArgs(): string[] {
  return ["-c", "credential.helper=", "-c", `credential.helper=${GIT_CREDENTIAL_HELPER}`];
}

/**
 * Environment making git use only the command's `GH_TOKEN`, never a helper
 * from the workspace's `.gitconfig`.
 */
const GIT_TOKEN_ENV: Record<string, string> = {
  GIT_CONFIG_COUNT: "2",
  GIT_CONFIG_KEY_0: "credential.helper",
  GIT_CONFIG_VALUE_0: "",
  GIT_CONFIG_KEY_1: "credential.helper",
  GIT_CONFIG_VALUE_1: GIT_CREDENTIAL_HELPER,
};

/** The repository a chat's checkout works in, when its project has a GitHub remote. */
async function chatRepository(
  userId: string,
  sessionId: string,
): Promise<{ owner: string; repository: string } | null> {
  const session = await loadCoderSession(userId, sessionId).catch((err: unknown) => {
    console.error(`Failed to load the coder session ${sessionId} for its GitHub token:`, err);
    return null;
  });
  if (!session) return null;

  // The checkout's remote is where pushes land, the project row is what it was
  // linked with. They diverge when a repository moves owner or org, and the
  // credential has to follow the push, so the worktree wins when it answers.
  const path = session.coderWorktree?.path;
  if (path) {
    const remote = await runGit(userId, {
      cwd: path,
      args: ["remote", "get-url", "origin"],
      allowFailure: true,
    }).catch((err: unknown) => {
      console.error(`Failed to read the origin of the checkout at ${path}:`, err);
      return null;
    });
    const fromCheckout =
      remote && remote.exitCode === 0 ? repositoryFromRemote(remote.stdout) : null;
    if (fromCheckout) return fromCheckout;
  }

  return repositoryFromRemote(session.project?.originUrl ?? null);
}

/**
 * The environment a command in one chat should carry.
 *
 * A chat anchored in a GitHub repository gets that owner's installation token;
 * a chat with no repository gets the person's own authorization, which reaches
 * every repository the app is installed on. Either way only one credential is
 * live: with the app as the source the account's own `GH_TOKEN` is dropped from
 * the command's environment, unless the instance lets that variable win.
 *
 * `userId` is the account the command speaks for; `sessionOwnerId` anchors the
 * repository lookup for a shared project's chat, whose rows belong to the
 * project owner.
 */
export async function resolveGithubChatEnv(
  userId: string,
  sessionId: string,
  ownEnv: Record<string, string> = {},
  options: { sessionOwnerId?: string } = {},
): Promise<GithubChatEnv> {
  await ensureGithubSource(userId);

  const sessionOwnerId = options.sessionOwnerId ?? userId;
  if (sessionOwnerId !== userId) {
    // A shared chat runs in the owner's workspace, so its files, git helpers
    // and gh login belong to the owner. Only the member's own credential may
    // answer here.
    const access = await resolveGithubAccess(userId, { ownEnv, asUser: true }).catch(
      (err: unknown) => {
        console.error(`Failed to resolve the GitHub credential of member ${userId}:`, err);
        return null;
      },
    );
    if (!access) return { env: { ...NO_CREDENTIAL_ENV }, stripOwnToken: true };
    return {
      env: { GH_TOKEN: access.token, ...GIT_TOKEN_ENV },
      stripOwnToken: true,
    };
  }

  const [source, precedence] = await Promise.all([
    readStoredGithubSource(userId),
    readGithubTokenPrecedence(),
  ]);
  if (source !== "app") return { env: {}, stripOwnToken: false };

  const policy = credentialPolicyFor(source, precedence);
  if (!policy.injectAppToken && (await readOwnGithubToken(userId, ownEnv))) {
    // The account's own variable is the credential, and it is already there.
    return { env: {}, stripOwnToken: false };
  }

  const repository = await chatRepository(sessionOwnerId, sessionId);
  const access = await resolveGithubAccess(userId, {
    ...(repository ? { repository } : {}),
    ownEnv,
  }).catch((err: unknown) => {
    console.error(`Failed to resolve the GitHub credential of session ${sessionId}:`, err);
    return null;
  });

  if (!access) {
    // A chat anchored in a repository the installation does not cover carries
    // no credential; one with no repository simply has nothing to add.
    return {
      env: repository ? { ...NO_CREDENTIAL_ENV } : {},
      stripOwnToken: policy.stripUserToken,
    };
  }
  if (access.kind === "variable") return { env: {}, stripOwnToken: false };
  // The installation token names the app, so the workspace's `gh` shim hands it
  // to the commands GitHub attributes to their author. The marker says which
  // token this chat carries, so the shim leaves the account's own variable alone.
  if (access.kind === "app-installation") {
    return {
      env: { GH_TOKEN: access.token, SAALE_GITHUB_SCOPED_TOKEN: "1" },
      stripOwnToken: policy.stripUserToken,
    };
  }
  return { env: { GH_TOKEN: access.token }, stripOwnToken: policy.stripUserToken };
}

/**
 * The GitHub credential and sandbox variables of the account a command acts for.
 *
 * A member's own variables are read in their workspace, so the workspace
 * owner's `GH_TOKEN` never answers for them.
 */
export async function resolveActorGithubCredential(
  actorId: string,
  context: string,
): Promise<{ token: string | null; ownEnv: Record<string, string> }> {
  const ownEnv: Record<string, string> = await resolveSandboxEnv(actorId).catch((err: unknown) => {
    console.error(`Failed to load sandbox variables for ${context} by ${actorId}:`, err);
    return {};
  });
  const commandEnv: Record<string, string> = await resolveGithubCommandEnv(actorId, {
    ownEnv,
  }).catch((err: unknown) => {
    console.error(`Failed to resolve the GitHub credential for ${context} by ${actorId}:`, err);
    return {};
  });
  return { token: commandEnv.GH_TOKEN ?? ownEnv.GH_TOKEN ?? null, ownEnv };
}

/**
 * The variables a server-side command that talks to GitHub should carry.
 *
 * `repository` anchors the call the way a chat is anchored; `asUser` asks for
 * the person's own authorization instead of an installation's.
 */
export async function resolveGithubCommandEnv(
  userId: string,
  options: {
    ownEnv?: Record<string, string> | undefined;
    repository?: { owner: string; repository?: string | undefined } | undefined;
    asUser?: boolean | undefined;
  } = {},
): Promise<Record<string, string>> {
  await ensureGithubSource(userId);

  const access = await resolveGithubAccess(userId, options).catch((err: unknown) => {
    console.error(`Failed to resolve the GitHub credential of ${userId}:`, err);
    return null;
  });
  return access ? { GH_TOKEN: access.token } : {};
}

/**
 * The token the connected person acts with, for the calls that are attributed.
 *
 * An installation token is the app, so a pull request it opens is authored by
 * the app's bot. Opening one is a single call whose author is read, so it uses
 * the person's own authorization instead — which also carries only what that
 * person may reach. Writes that a chat runs keep the installation's token; this
 * is not a replacement for it.
 *
 * `ownEnv` is the account's own sandbox variables, because
 * `admin.githubTokenPrecedence = "variable"` promises that a `GH_TOKEN` kept
 * there wins over the app. Without one there, the app is the only credential
 * left, so this still answers and the pull request keeps its author.
 */
export async function resolveGithubUserEnv(
  userId: string,
  ownEnv: Record<string, string> = {},
): Promise<Record<string, string>> {
  await ensureGithubSource(userId);

  const [source, precedence] = await Promise.all([
    readStoredGithubSource(userId),
    readGithubTokenPrecedence(),
  ]);
  if (source !== "app") return {};

  const policy = credentialPolicyFor(source, precedence);
  if (!policy.injectAppToken && ownEnv.GH_TOKEN) return {};

  const access = await readGithubUserAccess(userId).catch((err: unknown) => {
    console.error(`Failed to read the GitHub authorization of ${userId} for a command:`, err);
    return null;
  });
  if (!access) return {};

  await writeGithubCredentialFile(userId, access.accessToken).catch((err: unknown) => {
    console.error(`Failed to refresh the GitHub credential file of ${userId}:`, err);
  });
  return { GH_TOKEN: access.accessToken };
}
