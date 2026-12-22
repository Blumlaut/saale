import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { SessionManager, type CreateAgentSessionResult } from "@earendil-works/pi-coding-agent";
import { buildModelRuntime } from "@/lib/pi/models";
import { createSystemPromptLoader } from "@/lib/pi/processing-state";
import { createSaaleAgentSession } from "@/lib/pi/agent-session";
import { disposeModelRuntime } from "@/lib/pi/dispose-model-runtime";
import { resolveModelForPurpose } from "@/lib/pi/model-resolution";
import { recordUsage, usageFromSession } from "@/lib/usage/record";
import { createAgentIdleTimeout } from "@/lib/pi/agent-idle-timeout";
import { extractProviderError, type ProviderErrorSource } from "@/lib/pi/provider-error";
import { isClosedControllerError } from "@/lib/pi/sse-controller";

/**
 * POST /api/email/draft. Write a mail with the user's model.
 *
 * Uses a dedicated system prompt (no Pi agent noise) for clean email drafting.
 * Streams the response via SSE: token (cumulative text), done
 *
 * Body: {
 *   messageId?: string,   // the mail being answered, for reply and forward
 *   mode: "reply" | "reply_all" | "forward" | "compose",
 *   intent?: string,      // what the user wants said, when composing
 *   subject?: string,     // the composer's subject, when composing
 *   to?: string,          // the composer's recipients, when composing
 * }
 */
export async function POST(request: NextRequest) {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  const body = await request.json();
  const {
    messageId,
    mode = "reply",
    intent = "",
    subject = "",
    to = "",
  } = body as {
    messageId?: string;
    mode?: "reply" | "reply_all" | "forward" | "compose";
    intent?: string;
    subject?: string;
    to?: string;
  };

  const composing = mode === "compose";
  if (!messageId && !composing) {
    return NextResponse.json({ error: "messageId is required" }, { status: 400 });
  }

  const message = composing
    ? null
    : await prisma.emailMessage.findFirst({
        where: {
          id: messageId as string,
          account: { userId: authResult.user.id },
        },
        select: {
          id: true,
          fromName: true,
          fromEmail: true,
          to: true,
          subject: true,
          bodyText: true,
          bodyHtml: true,
          bodyPreview: true,
          date: true,
        },
      });

  if (!composing && !message) {
    return NextResponse.json({ error: "Message not found" }, { status: 404 });
  }

  // The usage record and the log lines name what was written.
  const draftRef = message?.id ?? "compose";

  // Build model runtime with user's providers
  const { modelRuntime } = await buildModelRuntime(authResult.user.id);

  // Resolve model for email_draft purpose (purpose override → global default)
  const modelInfo = await resolveModelForPurpose(authResult.user.id, "email_draft");

  let model;
  if (modelInfo) {
    model = modelRuntime.getModel(modelInfo.provider, modelInfo.name);
  }

  if (!model) {
    await disposeModelRuntime(modelRuntime);
    return NextResponse.json(
      { error: "No AI model configured. Set a default model in settings." },
      { status: 422 },
    );
  }

  // Fetch user's email writing style
  const emailSettings = await prisma.appSettings.findUnique({
    where: { userId: authResult.user.id },
    select: { emailWritingStyle: true },
  });

  // Custom system prompt. focused purely on email drafting, no Pi agent noise
  // Incorporate user's custom writing style if defined
  const modeInstruction =
    mode === "compose"
      ? `You are writing a new email. Write the body of it.`
      : mode === "forward"
        ? `You are forwarding this email to someone else. Write a brief introductory note before the forwarded content. Do NOT include the original message body. only the intro note.`
        : `You are replying to this email. Write a natural response addressing the content of the original message.`;

  const userStyleInstructions =
    emailSettings?.emailWritingStyle && emailSettings.emailWritingStyle.trim()
      ? `\n\nWriting style (defined by user):
${emailSettings.emailWritingStyle}`
      : "";

  const emailSystemPrompt = `You are an email drafting assistant. Your only job is to write clear, concise email responses.

${modeInstruction}
${userStyleInstructions}

Rules:
- Write only the email body text. no explanations, no meta-commentary
- Match the tone of the original message (professional, casual, urgent, etc.)
- Keep it concise and natural
- Do not include greetings like "Dear X" or sign-offs unless they match the original tone
- If the original message asks questions, answer them directly
- If the original message makes a request, acknowledge it clearly
- Output plain text only. no markdown formatting`;

  // Create a lightweight agent session. no tools, no thinking, just text completion
  let result: CreateAgentSessionResult;
  try {
    result = await createSaaleAgentSession(authResult.user.id, {
      sessionManager: SessionManager.inMemory(),
      modelRuntime,
      noTools: "all",
      model,
      customTools: [],
      resourceLoader: await createSystemPromptLoader(emailSystemPrompt, process.cwd()),
      thinkingLevel: "off",
    });
  } catch (err) {
    await disposeModelRuntime(modelRuntime);
    throw err;
  }

  const { session: piSession } = result;

  // Build the user prompt from the original email, or from what the composer holds
  const originalBody = message ? message.bodyText || message.bodyPreview || "" : "";
  const fromName = message ? message.fromName || message.fromEmail : "";
  const toField = message
    ? typeof message.to === "string"
      ? message.to
      : JSON.stringify(message.to || "")
    : "";

  const composePrompt = [
    "Write a new email.",
    to ? `To: ${to}` : "",
    subject ? `Subject: ${subject}` : "",
    intent.trim()
      ? `\nWhat the user wants to say:\n${intent.trim()}`
      : "\nThe user described nothing, so write a short, friendly message that fits the subject.",
  ]
    .filter(Boolean)
    .join("\n");

  const userPrompt = composing
    ? composePrompt
    : mode === "forward"
      ? `Forward this email:\n\nFrom: ${fromName} <${message?.fromEmail}>\nSubject: ${message?.subject}\n\n${originalBody}`
      : `Reply to this email:\n\nFrom: ${fromName} <${message?.fromEmail}>\nTo: ${toField}\nSubject: ${message?.subject}\n\n${originalBody}`;

  // Create SSE stream
  const encoder = new TextEncoder();
  let aborted = false;
  let currentText = "";

  /** Send an SSE event with proper newline escaping to prevent event injection. */
  function sendEvent(
    controller: ReadableStreamDefaultController,
    event: string,
    data: unknown,
  ): boolean {
    const json = JSON.stringify(data).replace(/\n/g, "\\n").replace(/\r/g, "\\r");
    try {
      controller.enqueue(encoder.encode(`event: ${event}\ndata: ${json}\n\n`));
      return true;
    } catch (err) {
      // A closed controller means the client left.
      if (!isClosedControllerError(err)) {
        console.error(`[email:${draftRef}] Failed to send ${event} event:`, err);
      }
      return false;
    }
  }

  /** Text blocks of an assistant message's content array. */
  function extractText(content: unknown[]): string {
    return content
      .filter(
        (c): c is Record<string, unknown> =>
          typeof c === "object" && c !== null && (c as Record<string, unknown>).type === "text",
      )
      .map((c) => (c.text as string) || "")
      .join("");
  }

  const stream = new ReadableStream({
    start(controller) {
      /** Idle window. a hung provider must not leave the stream open forever. */
      const IDLE_TIMEOUT_MS = 10 * 60_000;
      let finished = false;

      /** Bill the draft once, whichever way it ends. */
      let billed = false;
      const billDraft = () => {
        if (billed) return;
        billed = true;
        try {
          void recordUsage(
            usageFromSession(piSession.getSessionStats(), {
              userId: authResult.user.id,
              kind: "email_draft",
              provider: modelInfo?.provider ?? "",
              model: modelInfo?.name ?? "",
              refId: draftRef,
            }),
          );
        } catch (err) {
          console.error(`[email:${draftRef}] Failed to read the draft's usage:`, err);
        }
      };

      /**
       * End the response exactly once, whatever the outcome. The listener, the
       * idle timer and the session must all go: a disposed session aborts the
       * agent and cancels the cache warmer.
       */
      const close = (event: string, data: unknown) => {
        if (finished || aborted) return;
        finished = true;
        idleTimeout.clear();
        unsubscribe();
        billDraft();
        piSession.dispose();
        void disposeModelRuntime(modelRuntime);
        // Failed enqueue means the client is gone: nothing to close.
        if (!sendEvent(controller, event, data)) return;
        controller.close();
      };

      const fail = (message: string) => {
        console.error(`[email:${draftRef}] Draft generation failed:`, message);
        close("error", { error: message });
      };

      const idleTimeout = createAgentIdleTimeout({
        session: piSession,
        timeoutMs: IDLE_TIMEOUT_MS,
        label: `email-draft:${draftRef}`,
        onTimeout: () => {
          piSession.abort().catch((err) => {
            console.error(`[email:${draftRef}] Failed to abort stalled draft:`, err);
          });
          fail("Draft generation stalled (no activity for 10min)");
        },
      });

      /** How often the growing draft is re-sent to the composer. */
      const TOKEN_PUBLISH_INTERVAL_MS = 100;
      let lastTokenSentAt = 0;

      /** Outcome of the last finished attempt (see the `agent_end` case). */
      let lastAttemptError: string | null = null;
      let lastAttemptText = "";

      const unsubscribe = piSession.subscribe((event) => {
        if (aborted || finished) return;

        if (event.type === "message_update" && event.message.role === "assistant") {
          const text = extractText((event.message as { content: unknown[] }).content);
          currentText = text;
          // Deltas re-send the whole draft, so token by token costs the draft's
          // length again on every one. The composer only needs to keep up with
          // the eye; the close below still hands over the final text.
          const now = Date.now();
          if (text && now - lastTokenSentAt >= TOKEN_PUBLISH_INTERVAL_MS) {
            lastTokenSentAt = now;
            if (!sendEvent(controller, "token", { text })) {
              clientGone();
              return;
            }
          }
        }

        // One report per attempt: `agent_end` fires before any retry, and an
        // overflow failure (`willRetry: false`) is followed by a
        // compact-and-continue. so the final attempt is what counts.
        if (event.type === "agent_end" && !event.willRetry) {
          const lastAssistant = [...event.messages]
            .reverse()
            .find((m) => m.role === "assistant") as ProviderErrorSource | undefined;
          lastAttemptError = extractProviderError(lastAssistant);
          lastAttemptText = lastAssistant
            ? extractText((lastAssistant as { content: unknown[] }).content)
            : "";
        }

        // Only `agent_settled`. after retries, compaction and any continuation
        //. means the draft is complete. Closing on `agent_end` reported failed
        // or truncated drafts as successful empty ones.
        if (event.type === "agent_settled") {
          if (lastAttemptError && !lastAttemptText) {
            fail(lastAttemptError);
            return;
          }
          close("done", { text: lastAttemptText || currentText });
        }
      });

      // session.prompt(). not session.agent.prompt(). runs the SDK's preflight
      // and post-run processing (retries, overflow recovery, `agent_settled`).
      // The per-turn system prompt comes from the resource loader, so switching
      // to it does not reset the prompt the way agent.prompt() was thought to.
      piSession.prompt(userPrompt, { expandPromptTemplates: false }).catch((err: Error) => {
        fail(err.message);
      });

      /** The stream's client left: stop the draft and release the session. */
      const clientGone = () => {
        if (aborted || finished) return;
        aborted = true;
        idleTimeout.clear();
        unsubscribe();
        piSession.abort().catch((err) => {
          console.error(`[email:${draftRef}] Failed to abort draft on disconnect:`, err);
        });
        billDraft();
        piSession.dispose();
        void disposeModelRuntime(modelRuntime);
        try {
          controller.close();
        } catch (err) {
          if (!isClosedControllerError(err)) {
            console.error(`[email:${draftRef}] Failed to close the stream:`, err);
          }
        }
      };

      request.signal.addEventListener("abort", clientGone);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
