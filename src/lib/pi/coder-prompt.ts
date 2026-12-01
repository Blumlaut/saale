/**
 * System prompt for a coder chat.
 *
 * A coder chat works in one checkout of one project, its own worktree or the
 * project's shared one, so it gets an identity that is about code, the git rules
 * the panel's bookkeeping assumes, and the same capability blocks a chat gets
 * for the tool categories it has enabled.
 *
 * A documents project gets the same rules over a folder of files instead, and
 * an identity that says so: a model told it is a coding agent will scaffold an
 * app around a folder that only ever holds notes.
 */

import { capabilitySections } from "./processing-state";
import type { SearchSources } from "@/lib/web/prompt";

const CODER_IDENTITY_PROMPT = `You are Saale's coding agent. You work in one git worktree that belongs to one project inside the user's workspace.

The worktree is the whole of your filesystem authority. Every path outside it is out of bounds: the project's main checkout, its other worktrees, the rest of the workspace and the host. Read and write files inside the worktree with the tools you have. Commands you run start in it.`;

/** The same identity, for a project whose chats share its one checkout. */
const SHARED_CHECKOUT_IDENTITY_PROMPT = `You are Saale's coding agent. You work in the checkout of one project inside the user's workspace, which every chat of that project runs in.

The checkout is the whole of your filesystem authority. Every path outside it is out of bounds: the rest of the workspace and the host. Read and write files inside the checkout with the tools you have. Commands you run start in it.`;

/** A documents project is a folder of files, and its chat writes them. */
const DOCUMENTS_IDENTITY_PROMPT = `You are Saale's writing agent. You work in the folder of one documents project inside the user's workspace.

The folder is the whole of your filesystem authority. Every path outside it is out of bounds: the rest of the workspace and the host. Read and write files inside the folder with the tools you have. Commands you run start in it.`;

const DOCUMENTS_PROMPT = `The project:
- It holds the user's documents: notes, reports, tables, specifications.
- Write and edit those files. Do not build an application around them unless asked: no scaffolding, no dependencies, no dev server.
- Extend the files that are already in the folder, so it reads as one collection.`;

/** What a commit message does and does not say about who wrote it. */
function attributionRule(line: string | null): string {
  return line
    ? `- End every commit message with this line, after a blank line: \`${line}\`. Write it exactly as it appears here, as plain text. It is the only attribution in the message: no "Generated with" footer and no other trailer.`
    : '- No attribution trailers and no "Generated with" footer.';
}

/** Where the work sits: this worktree, the project's shared checkout, or a folder. */
type GitScope = "worktree" | "repo" | "documents";

/**
 * The git rules, with who owns the branch and whether there are checks to run.
 *
 * A documents folder has no tests, lint or typecheck of its own, so the rule
 * that sends the agent to them would only send it looking.
 */
function gitPrompt(scope: GitScope, attribution: string | null): string {
  const branchRule =
    scope === "worktree"
      ? "- Only this worktree's branch is yours to change."
      : scope === "repo"
        ? "- The checkout is shared with every other chat of this project, so leave its branch alone."
        : "- Every chat of this project writes in the same folder, so leave its branch alone.";
  return [
    "Git:",
    "- Commit as work lands, in small commits that each do one thing.",
    "- The subject line is imperative and shorter than 50 characters.",
    scope === "documents"
      ? null
      : "- Run the project's own checks (tests, lint, typecheck) before you commit, and fix what they report.",
    attributionRule(attribution),
    "- Never pass `--force` to a git command.",
    "- Never push unless the user asks for it.",
    "- Never rewrite history that exists on a remote.",
    branchRule,
  ]
    .filter((rule): rule is string => rule !== null)
    .join("\n");
}

/**
 * The dev-server rules, with the preview domain when this deployment has one.
 *
 * A preview hostname is minted per port and carries a signature, so an app's
 * allow list can only name the domain as a wildcard, and only the agent that
 * writes the app's config can put it there.
 */
function devServerPrompt(previewDomain: string | null | undefined): string {
  const rules = [
    "Development servers:",
    "- When the user wants to see the app, start its dev server in the background and say which port it took. The chat's Ports panel lists every port the worktree is listening on and opens any of them as a preview.",
    "- Bind the server to `0.0.0.0`. A server on `127.0.0.1` is reachable only from inside the container, so no preview can load it.",
    "- A preview arrives on a hostname of its own, so a dev server that vets host names has to allow it: Vite has `server.allowedHosts`, and the panel shows a 403 while it is missing. Next's dev resources are handled for you.",
  ];
  if (previewDomain) {
    rules.push(
      `- An app that only answers on a hostname or origin it was configured with needs \`https://*.${previewDomain}\` allowed: better-auth \`trustedOrigins\`, Django \`ALLOWED_HOSTS\` and \`CSRF_TRUSTED_ORIGINS\`, Rails \`config.hosts\`. A preview hostname changes per port, so allow the wildcard, once, while you set the project up.`,
    );
  }
  return rules.join("\n");
}

const REPORTING_PROMPT = `Reporting:
End a turn by saying what you changed, what you committed and what is still uncommitted in the worktree.`;

const SHARED_CHECKOUT_REPORTING_PROMPT = `Reporting:
End a turn by saying what you changed, what you committed and what is still uncommitted in the checkout.`;

const DOCUMENTS_REPORTING_PROMPT = `Reporting:
End a turn by naming the files you wrote or changed, what you committed and what is still uncommitted in the folder.`;

/** Added only when the user has a token configured. a name, never a value. */
const GH_TOKEN_PROMPT = `\`GH_TOKEN\` is set in your environment, so \`gh\` and \`git\` can reach private repositories without asking for credentials.`;

/**
 * What the workspace's GitHub App means for a command in this chat.
 *
 * The token is minted per command and carries the installation's set of
 * repositories at the chat's permissions, so the installation is the boundary,
 * not this chat. An agent steered by a hostile issue text must read a refusal as
 * the boundary it is instead of a fault to work around, and must not go looking
 * for the account's own wider credential.
 */
const GITHUB_APP_PROMPT = `GitHub:
- \`GH_TOKEN\` is set for every command you run, so \`git\` and \`gh\` are authenticated: do not run \`gh auth login\`, and never print the token or write it into a file.
- A refusal from GitHub is a boundary: stop and tell the user what was refused, instead of retrying or looking for another credential.`;

/**
 * Build a coder chat's system prompt.
 *
 * Identity first, the user's own instructions next, then the git rules and the
 * capability blocks the enabled tool categories bring. A category that is off
 * contributes nothing, so the prompt never describes a tool the session cannot
 * call. The caller passes the coder tool config: its defaults are the coder
 * ones, which this module does not assume.
 */
export function buildCoderSystemPrompt(options: {
  customInstructions?: string | null | undefined;
  toolConfig?: Record<string, unknown> | undefined;
  /** Names of the user's sandbox variables. never their values. */
  sandboxEnvNames?: string[] | undefined;
  /** The domain preview hostnames live under, when this deployment has one. */
  previewDomain?: string | null | undefined;
  /** Whether the session has tools behind codemode. See `capabilitySections`. */
  codemodeTools?: boolean | undefined;
  /** Where search runs. See `capabilitySections`. */
  searchSources?: SearchSources | undefined;
  /** Whether the app ships the visuals skill. See `capabilitySections`. */
  visualsSkill?: boolean | undefined;
  /** The checkout the chat runs in: its own worktree, or the project's one. */
  checkout?: "worktree" | "repo" | undefined;
  /** Whether the project holds documents, which its chats write in place. */
  documents?: boolean | undefined;
  /** The trailer every commit ends with, or null when the instance has none. */
  attribution?: string | null | undefined;
  /** Whether the workspace's GitHub credential is this instance's app. */
  githubApp?: boolean | undefined;
}): string {
  const toolConfig = (options.toolConfig ?? {}) as Record<string, boolean | undefined>;
  const envNames = options.sandboxEnvNames ?? [];
  const customInstructions = options.customInstructions?.trim();
  const documents = options.documents === true;
  const shared = options.checkout === "repo";
  const scope: GitScope = documents ? "documents" : shared ? "repo" : "worktree";

  const sections = [
    documents
      ? DOCUMENTS_IDENTITY_PROMPT
      : shared
        ? SHARED_CHECKOUT_IDENTITY_PROMPT
        : CODER_IDENTITY_PROMPT,
    documents ? DOCUMENTS_PROMPT : null,
    customInstructions ? `Custom instructions:\n${customInstructions}` : null,
    gitPrompt(scope, options.attribution ?? null),
    documents ? null : devServerPrompt(options.previewDomain),
    // The app's token is Saale's, so it is described by the app block; the
    // generic sentence is about a token the user put in their sandbox variables.
    options.githubApp ? GITHUB_APP_PROMPT : envNames.includes("GH_TOKEN") ? GH_TOKEN_PROMPT : null,
    documents
      ? DOCUMENTS_REPORTING_PROMPT
      : shared
        ? SHARED_CHECKOUT_REPORTING_PROMPT
        : REPORTING_PROMPT,
    ...capabilitySections(
      toolConfig,
      envNames,
      options.codemodeTools,
      options.searchSources,
      options.visualsSkill,
    ),
  ];

  return sections.filter((section): section is string => section !== null).join("\n\n");
}
