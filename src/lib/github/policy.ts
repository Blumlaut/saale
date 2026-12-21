/**
 * The credential policy, read from the account's stored settings.
 *
 * The source an account is linked through and the instance's precedence rule
 * decide which single credential a command carries. Nothing here touches a
 * workspace: the callers are the access resolver, the workspace applier and the
 * card's routes.
 */

import { ensureAdminSettings, ensureUserSettings } from "@/lib/settings/update";
import type { SessionBuildContext } from "@/lib/session-context";
import {
  GITHUB_SOURCE_NONE,
  GITHUB_TOKEN_PRECEDENCE_DEFAULT,
  isGithubSourceValue,
  isGithubTokenPrecedence,
  type GithubSource,
  type GithubTokenPrecedence,
} from "./source";

/**
 * The source this account stored, as the settings row says.
 *
 * Read here rather than through the settings registry so the caller cannot
 * confuse a stale value with a missing one: anything unrecognised means "not
 * linked", which is the safe default.
 */
export async function readStoredGithubSource(
  userId: string,
  ctx?: SessionBuildContext,
): Promise<GithubSource | ""> {
  const source = ctx ? ctx.appSettings() : ensureUserSettings(userId);
  const settings = await source.catch((err: unknown) => {
    console.error(`Failed to read the GitHub source of ${userId}:`, err);
    return null;
  });
  const stored = settings?.githubSource ?? GITHUB_SOURCE_NONE;
  return isGithubSourceValue(stored) ? stored : GITHUB_SOURCE_NONE;
}

/**
 * What an instance does when the app is the source *and* the account keeps its
 * own `GH_TOKEN` in the sandbox variables.
 *
 * One credential is always used, never both; this is only about which.
 */
export async function readGithubTokenPrecedence(): Promise<GithubTokenPrecedence> {
  const admin = await ensureAdminSettings().catch((err: unknown) => {
    console.error("Failed to read the GitHub token precedence of this instance:", err);
    return null;
  });
  const stored = admin?.githubTokenPrecedence ?? GITHUB_TOKEN_PRECEDENCE_DEFAULT;
  return isGithubTokenPrecedence(stored) ? stored : GITHUB_TOKEN_PRECEDENCE_DEFAULT;
}

/** What a command may carry, and what has to be taken away from it. */
export interface GithubCredentialPolicy {
  /** Whether the app's token may be put into a command's environment. */
  injectAppToken: boolean;
  /** Whether a `GH_TOKEN` the account set is removed from that environment. */
  stripUserToken: boolean;
}

/**
 * The one credential a command carries, from the source and the instance's
 * precedence rule.
 *
 * Pure, because this is the whole "never two credentials" guarantee: while the
 * app is the source, `app` precedence delivers the app's token and drops the
 * account's own variable, and `variable` precedence delivers nothing and leaves
 * that variable alone. With any other source this module has no opinion.
 */
export function credentialPolicyFor(
  source: GithubSource | "",
  precedence: GithubTokenPrecedence,
): GithubCredentialPolicy {
  if (source !== "app") return { injectAppToken: false, stripUserToken: false };
  return precedence === "variable"
    ? { injectAppToken: false, stripUserToken: false }
    : { injectAppToken: true, stripUserToken: true };
}

/** The same decision, read from the database. */
export async function githubCredentialPolicy(userId: string): Promise<GithubCredentialPolicy> {
  const [source, precedence] = await Promise.all([
    readStoredGithubSource(userId),
    readGithubTokenPrecedence(),
  ]);
  return credentialPolicyFor(source, precedence);
}
