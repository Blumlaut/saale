/**
 * A title and description for a pull request, written from the branch.
 *
 * The same method as triage: an ephemeral scout chat in the project's
 * checkout, with read-only tools, asked for one JSON object. The chat is a
 * child of the chat whose branch it describes, so it reads that chat's
 * checkout, and it is removed once its answer is recorded.
 */

import { createChatSessionRow } from "@/lib/chat/create-session";
import { deleteChatSession } from "@/lib/chat/delete-session";
import { respondInChat } from "@/lib/chat/respond-in-chat";
import { loadCoderSession } from "./changes";
import { checkoutOf } from "./checkout";
import {
  parsePullRequestDraftAnswer,
  pullRequestDraftPrompt,
  type PullRequestDraft,
} from "./pull-request-draft-rules";
import { resolveModelForPurpose } from "@/lib/pi/model-resolution";
import { READ_ONLY_CHECKOUT_TOOL_CONFIG } from "@/lib/pi/subagent-roles";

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

  const resolved = await resolveModelForPurpose(userId, "coder");
  if (!resolved) {
    throw new PullRequestDraftError(
      "No AI model configured. Set a default model in settings.",
      422,
    );
  }

  const chat = await createChatSessionRow(userId, {
    title: `Pull request draft: ${checkout.branch}`,
    projectId: session.projectId,
    parentSessionId: sessionId,
    agentRole: "scout",
    toolConfig: READ_ONLY_CHECKOUT_TOOL_CONFIG,
    modelProvider: resolved.provider,
    modelName: resolved.name,
  });

  try {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, DRAFT_TIMEOUT_MINUTES * 60_000);
    let turn;
    try {
      turn = await respondInChat({
        userId,
        sessionId: chat.id,
        allowSubagent: true,
        message: pullRequestDraftPrompt(checkout),
        signal: controller.signal,
      });
    } catch (err) {
      if (timedOut) {
        throw new PullRequestDraftError(
          `The draft took longer than ${DRAFT_TIMEOUT_MINUTES} minutes and was stopped.`,
          504,
        );
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
    if (timedOut) {
      throw new PullRequestDraftError(
        `The draft took longer than ${DRAFT_TIMEOUT_MINUTES} minutes and was stopped.`,
        504,
      );
    }
    if (turn.error) throw new PullRequestDraftError(turn.error, 502);
    const draft = parsePullRequestDraftAnswer(turn.reply);
    if (!draft) {
      throw new PullRequestDraftError("The model did not answer with a draft.", 502);
    }
    return draft;
  } finally {
    await deleteChatSession(userId, chat.id).catch((err: unknown) => {
      console.error(`Failed to remove the pull request draft chat ${chat.id}:`, err);
    });
  }
}
