/**
 * A title and description for a pull request, written from the branch.
 *
 * One-shot generation, like the email draft: no tools, no thinking, JSON out.
 * The dialog shows what comes back and the user edits it before creating.
 */

import { SessionManager, type AgentSession } from "@earendil-works/pi-coding-agent";
import { loadCoderSession } from "./changes";
import { checkoutOf } from "./checkout";
import { runInWorkspace, shellQuote } from "./git";
import { parsePullRequestDraft, type PullRequestDraft } from "./pull-request";
import { buildModelRuntime } from "@/lib/pi/models";
import { resolveModelForPurpose } from "@/lib/pi/model-resolution";
import { createSaaleAgentSession } from "@/lib/pi/agent-session";
import { createSystemPromptLoader } from "@/lib/pi/processing-state";
import { createAgentIdleTimeout } from "@/lib/pi/agent-idle-timeout";
import { disposeModelRuntime } from "@/lib/pi/dispose-model-runtime";
import { extractProviderError } from "@/lib/pi/provider-error";
import { recordUsage, usageFromSession } from "@/lib/usage/record";

/** A generation that goes quiet is hung, not slow. */
const GENERATE_IDLE_TIMEOUT_MS = 2 * 60_000;

/** What `git log` and `git diff --stat` give the model, cut short. */
const MATERIAL_LIMIT = 6000;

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

const SYSTEM_PROMPT = `You write pull request titles and descriptions for a code change.

Rules:
- Reply with one JSON object only: {"title": "...", "body": "..."}.
- The title is one line, under 72 characters, in the imperative mood, with no prefix like "feat:" and no trailing period.
- The body is Markdown. Start with one short summary paragraph, then a "## Changes" section with bullets for the notable changes. Keep it factual and brief.
- Describe only what the commits and changed files show. Never invent tests, numbers or behaviour.`;

/** The branch's commits since its base, and what changed in them. */
async function branchMaterial(
  userId: string,
  sessionId: string,
): Promise<{ branch: string; material: string } | null> {
  const session = await loadCoderSession(userId, sessionId);
  const checkout = session ? checkoutOf(session) : null;
  if (!checkout) return null;

  const base = checkout.baseSha;
  const range = base ? `${base}..HEAD` : "HEAD";
  const [log, stat] = await Promise.all([
    runInWorkspace(userId, {
      cwd: checkout.path,
      command: `git log --oneline ${shellQuote(range)}`,
      timeoutSeconds: 30,
    }),
    runInWorkspace(userId, {
      cwd: checkout.path,
      command: `git diff --stat ${shellQuote(range)}`,
      timeoutSeconds: 30,
    }),
  ]);
  const commits = log.exitCode === 0 ? log.stdout.trim() : "";
  const changes = stat.exitCode === 0 ? stat.stdout.trim() : "";
  if (!commits && !changes) return null;
  return {
    branch: checkout.branch,
    material: [commits ? `Commits:\n${commits}` : "", changes ? `Changed files:\n${changes}` : ""]
      .filter(Boolean)
      .join("\n\n")
      .slice(0, MATERIAL_LIMIT),
  };
}

/** Generate a title and description for the branch, from its commits. */
export async function generatePullRequestDraft(
  userId: string,
  sessionId: string,
): Promise<PullRequestDraft> {
  const material = await branchMaterial(userId, sessionId);
  if (!material) {
    throw new PullRequestDraftError("This branch has no commits to describe yet.", 400);
  }

  const { modelRuntime } = await buildModelRuntime(userId);
  const modelInfo = await resolveModelForPurpose(userId, "coder");
  const model = modelInfo ? modelRuntime.getModel(modelInfo.provider, modelInfo.name) : undefined;
  if (!model) {
    await disposeModelRuntime(modelRuntime);
    throw new PullRequestDraftError(
      "No AI model configured. Set a default model in settings.",
      422,
    );
  }

  let session: AgentSession;
  try {
    ({ session } = await createSaaleAgentSession(userId, {
      sessionManager: SessionManager.inMemory(),
      modelRuntime,
      noTools: "all",
      model,
      customTools: [],
      resourceLoader: await createSystemPromptLoader(SYSTEM_PROMPT, process.cwd()),
      thinkingLevel: "off",
    }));
  } catch (err) {
    await disposeModelRuntime(modelRuntime);
    throw err;
  }

  return new Promise((resolve, reject) => {
    let disposed = false;
    const disposeRun = () => {
      if (disposed) return;
      disposed = true;
      idleTimeout.clear();
      unsubscribe();
      session.dispose();
      void disposeModelRuntime(modelRuntime);
    };

    const idleTimeout = createAgentIdleTimeout({
      session,
      timeoutMs: GENERATE_IDLE_TIMEOUT_MS,
      label: `pull-request-draft:${sessionId}`,
      onTimeout: () => {
        session.abort().catch((err: unknown) => {
          console.error(`Failed to abort stalled pull request draft for ${sessionId}:`, err);
        });
        disposeRun();
        reject(new PullRequestDraftError("Pull request draft generation stalled.", 504));
      },
    });

    const unsubscribe = session.subscribe((event) => {
      if (event.type !== "agent_end") return;
      const lastMsg = event.messages.findLast((m) => m.role === "assistant");
      const providerError = lastMsg ? extractProviderError(lastMsg) : null;
      const text =
        lastMsg?.content
          ?.filter(
            (c) =>
              typeof c === "object" &&
              c !== null &&
              (c as { type?: unknown }).type === "text" &&
              "text" in c,
          )
          .map((c) => (c as { text: string }).text)
          .join("") ?? "";
      try {
        void recordUsage(
          usageFromSession(session.getSessionStats(), {
            userId,
            kind: "coder",
            provider: modelInfo?.provider ?? "",
            model: modelInfo?.name ?? "",
            refId: sessionId,
          }),
        );
      } catch (err) {
        console.error(`Failed to read the pull request draft usage for ${sessionId}:`, err);
      }
      disposeRun();
      if (providerError && !text) {
        reject(new PullRequestDraftError(providerError, 502));
        return;
      }
      const draft = parsePullRequestDraft(text);
      if (!draft) {
        reject(new PullRequestDraftError("The model did not return a usable title.", 502));
        return;
      }
      resolve(draft);
    });

    session.agent
      .prompt(
        `Branch: ${material.branch}\n\n${material.material}\n\nWrite the title and description for this pull request.`,
      )
      .catch((err: unknown) => {
        console.error(`Failed to generate a pull request draft for ${sessionId}:`, err);
        disposeRun();
        reject(
          err instanceof Error
            ? err
            : new PullRequestDraftError("Could not generate a draft.", 500),
        );
      });
  });
}
