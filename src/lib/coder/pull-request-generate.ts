/**
 * A title and description for a pull request, written from the branch.
 *
 * A scout reading of the branch's checkout, like triage: the reading chat is
 * a child of the chat whose branch it describes, so it reads that chat's
 * checkout, and it is removed once its answer lands.
 */

import { loadCoderSession } from "./changes";
import { checkoutOf } from "./checkout";
import {
  parsePullRequestDraftAnswer,
  pullRequestDraftPrompt,
  type PullRequestDraft,
} from "./pull-request-draft-rules";
import { runScoutReading, ScoutReadingError } from "./scout-reading";

/** Minutes a draft reading gets before it is stopped. */
const DRAFT_TIMEOUT_MINUTES = 5;

/** Why generation failed, in words the dialog can show. */
export class PullRequestDraftError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "PullRequestDraftError";
  }
}

/** Generate a title and description for the branch, from its commits. */
export async function generatePullRequestDraft(
  userId: string,
  sessionId: string,
): Promise<PullRequestDraft> {
  const session = await loadCoderSession(userId, sessionId);
  const checkout = session ? checkoutOf(session) : null;
  if (!session?.projectId || !checkout) {
    throw new PullRequestDraftError("This chat has no checkout to write a pull request from.", 400);
  }

  let reply: string;
  try {
    ({ reply } = await runScoutReading(userId, {
      title: `Pull request draft: ${checkout.branch}`,
      projectId: session.projectId,
      parentSessionId: sessionId,
      prompt: pullRequestDraftPrompt(checkout),
      timeoutMinutes: DRAFT_TIMEOUT_MINUTES,
      purpose: "coder",
      noModelMessage: "No AI model configured. Set a default model in settings.",
      label: "The draft",
      logLabel: "pull request draft",
    }));
  } catch (err) {
    if (err instanceof ScoutReadingError) {
      throw new PullRequestDraftError(
        err.message,
        err.kind === "no-model" ? 422 : err.kind === "timeout" ? 504 : 502,
      );
    }
    throw err;
  }

  const draft = parsePullRequestDraftAnswer(reply);
  if (!draft) {
    throw new PullRequestDraftError("The model did not answer with a draft.", 502);
  }
  return draft;
}
