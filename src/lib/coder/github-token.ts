/**
 * The token of the workspace's own gh login, for GitHub reads the web process
 * makes itself.
 *
 * A workspace signed in through the GitHub CLI keeps its token in gh's config.
 * The web process cannot read that config, so it asks gh for the token inside
 * the workspace. A deployment that cannot run commands answers null and the
 * public GitHub API still works without a token.
 */

import { GITHUB_HOST } from "@/lib/integrations/github";
import { canExec } from "@/lib/sandbox/client";
import { runInWorkspace } from "./git";

/** gh answers at once; a stuck command must not hold a GitHub read open. */
const TOKEN_TIMEOUT_SECONDS = 15;

export async function readGithubCliToken(userId: string): Promise<string | null> {
  if (!canExec()) return null;
  try {
    const result = await runInWorkspace(userId, {
      cwd: ".",
      command: `gh auth token --hostname ${GITHUB_HOST}`,
      timeoutSeconds: TOKEN_TIMEOUT_SECONDS,
    });
    if (result.exitCode !== 0) return null;
    const lines = result.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    return lines.at(-1) ?? null;
  } catch (err) {
    console.error(`Failed to read the GitHub CLI token of ${userId}:`, err);
    return null;
  }
}
