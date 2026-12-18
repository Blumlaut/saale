/**
 * What "one source at a time" means on disk.
 *
 * Two sources exist — the GitHub CLI's own login and this instance's GitHub App
 * (see `source.ts`) — and a workspace carries exactly one of them. What
 * that comes to in the workspace is this module:
 *
 * - `~/.gitconfig` holds one credential helper for `github.com`: the app's when
 *   the app is the source, and none when the CLI owns the credential, because
 *   `gh auth setup-git` writes its own. `withCredentialHelper()` enforces the
 *   "one" part by removing every entry in that subsection first.
 * - The app's helper reads its token from a file on the volume, which is written
 *   when a token is minted and removed with the source. The CLI's token stays
 *   where gh keeps it, in `~/.config/gh`.
 *
 * The helper script itself lives in `~/.local/bin` on the volume rather than only
 * in the sandbox image: a container created before this feature existed has the
 * old image and would never find a script that only shipped in a new one.
 */

import fs from "node:fs/promises";
import path from "node:path";
import { GITCONFIG_FILE, coderWorkspaceRoot } from "@/lib/coder/paths";
import {
  ensureGitconfig,
  gitIdentityFor,
  withCredentialHelper,
  withoutCredentialHelper,
} from "@/lib/coder/gitconfig";
import { prisma } from "@/lib/db";
import { GITHUB_HOST_URL } from "./shared";
import { isNotFoundError } from "@/lib/files/errors";
import { writeWorkspaceFile } from "@/lib/sandbox/workspace";
import { signOutGithub, pointGitAtGh } from "./cli";
import { GithubAppError, readGithubUserAccess } from "./app";
import type { GithubSource } from "./source";

/** The helper script, relative to the workspace root (`$HOME` in the container). */
export const GITHUB_HELPER_FILE = ".local/bin/saale-git-credential";

/** Where the app's helper finds the token for a repository owner. */
export const GITHUB_CREDENTIAL_FILE = ".saale/github.json";

/** Where `gh auth login` keeps the token of a CLI login, relative to the workspace root. */
export const GITHUB_CLI_HOSTS_FILE = ".config/gh/hosts.yml";

/**
 * A `gh` that talks as the app, earlier on the PATH than the real one.
 *
 * The app's token reaches Saale's own commands through the environment, but an
 * agent that types `gh pr create` itself gets no such environment — and in app
 * mode its gh login is gone. This shim closes that: it exports the token and
 * hands over to the binary in `/usr/bin`, so `gh` behaves the same whether Saale
 * called it or the model did. It also picks the token to hand over: what a
 * command creates on GitHub is attributed to the token's owner.
 */
export const GITHUB_GH_SHIM_FILE = ".local/bin/gh";

/** Sign the workspace's GitHub CLI out, so nothing answers beside our helper. */
async function signOutGithubCli(userId: string): Promise<void> {
  const status = await signOutGithub(userId).catch((err: unknown) => {
    console.error(`Failed to sign the GitHub CLI out of the workspace of ${userId}:`, err);
    return null;
  });
  if (status?.error) {
    console.error(`The GitHub CLI sign-out for ${userId} reported: ${status.error}`);
  }
}

/** The helper as git config wants it: the `!` makes git run it through a shell. */
export function githubHelperCommand(userId: string): string {
  return `!${path.join(coderWorkspaceRoot(userId), GITHUB_HELPER_FILE)}`;
}

/** Whether a `.gitconfig` helper entry is the one Saale wrote. */
function isSaaleHelper(helper: string): boolean {
  return helper.endsWith(`/${GITHUB_HELPER_FILE}`);
}

/**
 * Give the workspace the helper of the active source, and no other.
 *
 * Idempotent, and cheap enough to call before every remote command: an entry
 * that is already the only one and matches leaves the file untouched. A `.gitconfig`
 * that does not exist yet is created with just this subsection — the commit
 * identity is `ensureGitconfig`'s job, not this one's.
 *
 * Leaving the app source takes Saale's own entry away and nothing else: the
 * helper `gh auth setup-git` wrote is the credential git falls back on while the
 * CLI owns the login, and emptying the subsection instead leaves a plain
 * `git push` with no username to try.
 */
export async function applyGithubHelper(userId: string, source: GithubSource | ""): Promise<void> {
  const target = path.join(coderWorkspaceRoot(userId), GITCONFIG_FILE);

  const existing = await fs.readFile(target, "utf8").catch((err: unknown) => {
    if (isNotFoundError(err)) return "";
    throw err;
  });

  const body =
    source === "app"
      ? withCredentialHelper(existing, GITHUB_HOST_URL, githubHelperCommand(userId))
      : withoutCredentialHelper(existing, GITHUB_HOST_URL, isSaaleHelper);
  if (body === existing) return;

  await writeWorkspaceFile(userId, GITCONFIG_FILE, Buffer.from(body, "utf8"));
}

// ─── The helper script ──────────────────────────────────────────────────────

/**
 * The script git calls for github.com while the app is the source.
 *
 * It answers git's credential protocol (`get`, `store`, `erase`) from the token
 * file, and — crucially — falls back to `gh auth git-credential` when there is no
 * token. A stale token therefore degrades to the CLI login instead of failing a
 * push outright.
 *
 * Commands Saale starts carry `GH_TOKEN` (see `resolveGithubCommandEnv`), but a
 * command the agent types in a terminal has only what the shell has, which is
 * why `installGhShim` puts a `gh` in front of the real one: the shim reads the
 * same token file when nothing narrower is set.
 */
const HELPER_SCRIPT = `#!/bin/sh
# Written by Saale. Answers git's credential request for github.com from the
# token file, and delegates to the GitHub CLI when there is no token.
#
# A chat that may not reach GitHub carries this variable. Git's helper list is
# reset for such a command, but a caller that builds its own environment must not
# land on the token file either, so the reader refuses by itself.
if [ -n "$SAALE_NO_GITHUB_CREDENTIAL" ]; then
  echo "saale: this chat carries no GitHub credential for its repository" >&2
  exit 1
fi
case "$1" in
  get)
    body=$(cat)
    # A token in the environment is the narrowest one there is: the installation
    # token Saale minted for the chat that runs this command.
    if [ -n "$GH_TOKEN" ]; then
      echo "username=x-access-token"
      echo "password=$GH_TOKEN"
      exit 0
    fi
    token=$(sed -n 's/.*"token"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p' "\${CREDENTIAL_FILE}" 2>/dev/null)
    if [ -n "$token" ]; then
      echo "username=x-access-token"
      echo "password=$token"
      exit 0
    fi
    printf '%s\\n' "$body" | exec /usr/bin/gh auth git-credential "$@"
    ;;
  store|erase)
    exec /usr/bin/gh auth git-credential "$@"
    ;;
esac
exit 0
`;

const GH_SHIM_SCRIPT = `#!/bin/sh
# Written by Saale. Runs the real gh with the app's token while the app is the
# source, so a command typed by the agent and one run by Saale behave the same.
#
# GitHub names the token's owner as the author of what it creates, and an
# installation token names the app. A command that creates something — a pull
# request, an issue, a comment, a review, a release — therefore takes the token
# file, which is the connected account's own, even when the chat carries the
# app's narrowed token. SAALE_GITHUB_SCOPED_TOKEN is that chat's marker: without
# it the chat's GH_TOKEN is the account's own variable and it stays.
#
# A chat whose repository the installation does not cover carries this variable:
# both readers of the token file refuse then, git through its helper and gh here,
# so such a command fails instead of reaching for the account's wider token.
if [ -n "$SAALE_NO_GITHUB_CREDENTIAL" ]; then
  echo "saale: this chat carries no GitHub credential for its repository" >&2
  exit 1
fi
attributed=""
case "$1 $2" in
  "pr create"|"pr edit"|"pr comment"|"pr review"|"pr merge"|"pr close"|"pr reopen"|"pr ready")
    attributed="1"
    ;;
  "issue create"|"issue edit"|"issue comment"|"issue close"|"issue reopen"|"release create")
    attributed="1"
    ;;
esac
use_file=""
if [ -z "$GH_TOKEN" ]; then # the chat's token wins
  use_file="1"
fi
if [ -n "$attributed" ] && [ -n "$SAALE_GITHUB_SCOPED_TOKEN" ]; then
  use_file="1"
fi
if [ -n "$use_file" ]; then
  token=$(sed -n 's/.*"token"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p' "\${CREDENTIAL_FILE}" 2>/dev/null)
  if [ -n "$token" ]; then
    GH_TOKEN="$token"
    export GH_TOKEN
  fi
fi
exec /usr/bin/gh "$@"
`;

/** Where the app's token is written, absolute (the helper needs it inlined). */
export function credentialPath(userId: string): string {
  return path.join(coderWorkspaceRoot(userId), GITHUB_CREDENTIAL_FILE);
}

/** The `gh` shim, as it is written into one workspace. */
export function githubGhShimScript(userId: string): string {
  return GH_SHIM_SCRIPT.replace("${CREDENTIAL_FILE}", credentialPath(userId));
}

/** The helper script, as it is written into one workspace. */
export function githubHelperScript(userId: string): string {
  return HELPER_SCRIPT.replace("\${CREDENTIAL_FILE}", credentialPath(userId));
}

/**
 * Write one script and mark it executable, whoever owns the workspace.
 *
 * A script that already says what it would say is left alone: a reconcile runs
 * before commands too, and rewriting an unchanged file every minute is work for
 * nothing.
 */
async function installScript(userId: string, relative: string, body: string): Promise<void> {
  const target = path.join(coderWorkspaceRoot(userId), relative);
  const existing = await fs.readFile(target, "utf8").catch((err: unknown) => {
    if (isNotFoundError(err)) return null;
    throw err;
  });
  if (existing === body) return;

  const absolute = await writeWorkspaceFile(userId, relative, Buffer.from(body, "utf8"));
  await fs.chmod(absolute, 0o755).catch((err: unknown) => {
    console.error(`Failed to make ${absolute} executable:`, err);
  });
}

/** Write the helper and mark it executable, whoever owns the workspace. */
async function installHelperScript(userId: string): Promise<void> {
  await installScript(userId, GITHUB_HELPER_FILE, githubHelperScript(userId));
}

/** Write the shim that runs the real `gh` with the app's token. */
async function installGhShim(userId: string): Promise<void> {
  await installScript(userId, GITHUB_GH_SHIM_FILE, githubGhShimScript(userId));
}

/** Take the shim away, so the real gh runs as the CLI login again. */
async function removeGhShim(userId: string): Promise<void> {
  await fs
    .rm(path.join(coderWorkspaceRoot(userId), GITHUB_GH_SHIM_FILE), { force: true })
    .catch((err: unknown) => {
      console.error(`Failed to remove the gh shim for ${userId}:`, err);
    });
}

/** Store the token the helper reads. Nothing else is written there. */
async function writeCredential(userId: string, token: string): Promise<void> {
  await writeWorkspaceFile(
    userId,
    GITHUB_CREDENTIAL_FILE,
    Buffer.from(`${JSON.stringify({ token })}\n`, "utf8"),
  );
}

/**
 * Keep the token file in step with the freshest user token.
 *
 * The shim and the git helper read this file when a command carries no
 * `GH_TOKEN` of its own, so a refreshed token has to land here too.
 */
export async function writeGithubCredentialFile(userId: string, token: string): Promise<void> {
  const absolute = credentialPath(userId);
  const wanted = `${JSON.stringify({ token })}\n`;
  const existing = await fs.readFile(absolute, "utf8").catch((err: unknown) => {
    if (!isNotFoundError(err)) {
      console.error(`Failed to read the GitHub credential file of ${userId}:`, err);
    }
    return null;
  });
  if (existing !== wanted) await writeCredential(userId, token);
}

/** Take the token away; the helper then falls back to the CLI. */
async function removeCredential(userId: string): Promise<void> {
  await fs.rm(credentialPath(userId), { force: true }).catch((err: unknown) => {
    console.error(`Failed to remove the GitHub credential file for ${userId}:`, err);
  });
}

// ─── Applying the source ────────────────────────────────────────────────────

/**
 * Give the workspace the credential of the active source, and no other.
 *
 * `app`: the helper and a token file, and `gh` is signed out of the workspace so
 * its own token cannot answer a command beside ours.
 * `cli` or nothing: our helper and file go away, and gh's own login is what
 * commands use — so a workspace that carried the app's helper gets gh's entry
 * back, since ours took the place of it.
 */
export async function applyGithubSource(
  userId: string,
  source: GithubSource | "",
  options: { cliLogin?: string | null } = {},
): Promise<void> {
  if (source !== "app") {
    await applyGithubHelper(userId, source);
    await removeCredential(userId);
    await removeGhShim(userId);
    await applyGitIdentity(userId, null);
    if (options.cliLogin) await pointGitAtGh(userId);
    return;
  }

  const access = await readGithubUserAccess(userId);
  if (!access) {
    throw new GithubAppError(
      "Connect GitHub again: the app's authorization has expired, so the workspace cannot be given a token.",
    );
  }

  await installHelperScript(userId);
  await installGhShim(userId);
  await writeGithubCredentialFile(userId, access.accessToken);
  await applyGithubHelper(userId, "app");
  // `cliLogin` null means the probe found no CLI login to sign out of; callers
  // that pass no value at all get the unconditional sign-out.
  if (options.cliLogin !== null) await signOutGithubCli(userId);
  await applyGitIdentity(userId, { login: access.login });
}

/**
 * Point the commit identity at whoever pushes.
 *
 * With the app in place the pusher is the app, so a plain commit reads as the
 * bot's work; the connected account and its `users.noreply.github.com` address
 * are what GitHub links back to the person. Without the app the identity is the
 * account's own, and an installation that was removed goes back to it.
 */
async function applyGitIdentity(userId: string, author: { login: string } | null): Promise<void> {
  const user = await prisma.user
    .findUnique({
      where: { id: userId },
      select: { name: true, username: true, email: true },
    })
    .catch((err: unknown) => {
      console.error(`Failed to read the account of ${userId} for its commit identity:`, err);
      return null;
    });
  if (!user) return;

  await ensureGitconfig(userId, gitIdentityFor(user, author)).catch((err: unknown) => {
    console.error(`Failed to write the commit identity of ${userId}:`, err);
  });
}
