/**
 * The repositories an account's GitHub credential can see, for picking one.
 *
 * The credential comes from `resolveGithubAccess` with no repository anchor, so
 * it is whatever the account set up: the app's own authorization, its
 * `GH_TOKEN`, or a `gh auth login`. No credential answers with an empty list,
 * so the setup flow keeps its pasted URL and says nothing about GitHub.
 */

import { resolveGithubAccess } from "./access";
import { githubApiFetch } from "./api";

export interface GithubUserRepository {
  /** GitHub's numeric id, as a string. */
  id: string;
  name: string;
  /** `owner/name`. */
  fullName: string;
  /** The HTTPS clone URL, what the project create takes. */
  cloneUrl: string;
  htmlUrl: string;
  isPrivate: boolean;
  defaultBranch: string | null;
}

/** At most this many pages of a hundred, so one slow account stays one dialog. */
const MAX_PAGES = 5;
const PER_PAGE = 100;

/** A refusal worth reading, cut to what the dialog can show. */
export class GithubRepositoriesError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GithubRepositoriesError";
  }
}

/** One entry of GitHub's `/user/repos` answer, as far as the picker reads it. */
function toRepository(entry: unknown): GithubUserRepository | null {
  if (!entry || typeof entry !== "object") return null;
  const row = entry as Record<string, unknown>;
  if (
    typeof row.id !== "number" ||
    typeof row.name !== "string" ||
    typeof row.full_name !== "string" ||
    typeof row.clone_url !== "string" ||
    typeof row.html_url !== "string"
  ) {
    return null;
  }
  return {
    id: String(row.id),
    name: row.name,
    fullName: row.full_name,
    cloneUrl: row.clone_url,
    htmlUrl: row.html_url,
    isPrivate: row.private === true,
    defaultBranch: typeof row.default_branch === "string" ? row.default_branch : null,
  };
}

/**
 * Every repository the account's credential lists, newest activity first.
 *
 * GitHub's list is the account's own view: owned, collaborated and organization
 * repositories, not just the ones an installation covers. Cloning still goes
 * through the same credential the clone path resolves, so a pick that the
 * clone cannot reach fails there, with its own message.
 */
export async function listUserRepositories(userId: string): Promise<GithubUserRepository[]> {
  const access = await resolveGithubAccess(userId);
  if (!access) return [];

  const repositories: GithubUserRepository[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const url = `https://api.github.com/user/repos?affiliation=owner,collaborator,organization_member&per_page=${PER_PAGE}&page=${page}&sort=updated&direction=desc`;
    let response: Response;
    try {
      response = await githubApiFetch(url, { token: access.token });
    } catch (err) {
      console.error(`Failed to reach GitHub for ${userId}'s repositories:`, err);
      throw new GithubRepositoriesError("GitHub could not be reached.");
    }
    if (!response.ok) {
      console.error(`GitHub answered ${response.status} listing ${userId}'s repositories.`);
      throw new GithubRepositoriesError(`GitHub answered ${response.status}.`);
    }
    let entries: unknown;
    try {
      entries = await response.json();
    } catch (err) {
      console.error(`Failed to read GitHub's repository list for ${userId}:`, err);
      throw new GithubRepositoriesError("GitHub sent an answer that could not be read.");
    }
    if (!Array.isArray(entries)) {
      console.error(`GitHub listed ${userId}'s repositories without an array.`);
      throw new GithubRepositoriesError("GitHub sent an answer that could not be read.");
    }
    for (const entry of entries) {
      const repository = toRepository(entry);
      if (repository) repositories.push(repository);
    }
    if (entries.length < PER_PAGE) break;
  }
  return repositories;
}
