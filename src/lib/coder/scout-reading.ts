/**
 * One reading by an ephemeral scout chat.
 *
 * The shape triage and pull request drafts share: resolve a model for a
 * purpose, open a read-only scout chat, ask it one prompt under a time limit,
 * and remove the chat once the answer lands. What the prompt asks and what the
 * reply means stays with the caller.
 */

import { createChatSessionRow } from "@/lib/chat/create-session";
import { deleteChatSession } from "@/lib/chat/delete-session";
import { respondInChat } from "@/lib/chat/respond-in-chat";
import { resolveModelForPurpose } from "@/lib/pi/model-resolution";
import { READ_ONLY_CHECKOUT_TOOL_CONFIG } from "@/lib/pi/subagent-roles";

/** Why a reading failed, and how badly: no model, a stopped run, or a turn that errored. */
export class ScoutReadingError extends Error {
  constructor(
    message: string,
    readonly kind: "no-model" | "timeout" | "turn",
  ) {
    super(message);
    this.name = "ScoutReadingError";
  }
}

export interface ScoutReadingOptions {
  title: string;
  projectId: string;
  prompt: string;
  /** Minutes the reading gets before it is stopped. */
  timeoutMinutes: number;
  /** The purpose the model is resolved for. */
  purpose: string;
  /** A model override for the purpose, as the caller stores it. */
  modelOverride?: string | null;
  /** The chat whose checkout the reading runs in, when it is a child of one. */
  parentSessionId?: string;
  origin?: string;
  /** What a missing model means for this reading. */
  noModelMessage: string;
  /** The reading's name in timeout and log lines, e.g. "The triage". */
  label: string;
  /** Where a failed chat removal is logged. */
  logLabel: string;
}

/** Ask one scout chat a question and take its reply, then remove the chat. */
export async function runScoutReading(
  userId: string,
  options: ScoutReadingOptions,
): Promise<{ reply: string; model: string }> {
  const resolved = await resolveModelForPurpose(userId, options.purpose, options.modelOverride);
  if (!resolved) throw new ScoutReadingError(options.noModelMessage, "no-model");

  const chat = await createChatSessionRow(userId, {
    title: options.title,
    ...(options.origin ? { origin: options.origin } : {}),
    projectId: options.projectId,
    ...(options.parentSessionId ? { parentSessionId: options.parentSessionId } : {}),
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
    }, options.timeoutMinutes * 60_000);
    let turn;
    try {
      turn = await respondInChat({
        userId,
        sessionId: chat.id,
        ...(options.parentSessionId ? { allowSubagent: true } : {}),
        message: options.prompt,
        signal: controller.signal,
      });
    } catch (err) {
      if (timedOut) {
        throw new ScoutReadingError(
          `${options.label} took longer than ${options.timeoutMinutes} minutes and was stopped.`,
          "timeout",
        );
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
    if (timedOut) {
      throw new ScoutReadingError(
        `${options.label} took longer than ${options.timeoutMinutes} minutes and was stopped.`,
        "timeout",
      );
    }
    if (turn.error) throw new ScoutReadingError(turn.error, "turn");
    return { reply: turn.reply, model: `${resolved.provider}:${resolved.name}` };
  } finally {
    await deleteChatSession(userId, chat.id).catch((err: unknown) => {
      console.error(`Failed to remove the ${options.logLabel} chat ${chat.id}:`, err);
    });
  }
}
