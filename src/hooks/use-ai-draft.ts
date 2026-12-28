"use client";

import { useCallback, useState } from "react";
import { toast } from "sonner";

/** What the model is asked to write: a new mail, or an answer to one. */
export interface AiDraftRequest {
  mode: "reply" | "reply_all" | "forward" | "compose";
  /** The mail being answered, for every mode but compose. */
  messageId?: string;
  /** What the user wants said, when composing from nothing. */
  intent?: string;
  subject?: string;
  to?: string;
}

/**
 * A mail written by the user's model, streamed into the composer.
 *
 * The route holds the prompt and the user's writing style; this keeps only what
 * every caller does with the answer: grow the body as words arrive, and say why
 * when nothing arrives.
 */
export function useAiDraft(onText: (text: string) => void, onError: (message: string) => void) {
  const [generating, setGenerating] = useState(false);

  const generate = useCallback(
    async (request: AiDraftRequest) => {
      setGenerating(true);
      onError("");
      let draftText = "";

      try {
        const response = await fetch("/api/email/draft", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(request),
        });

        if (!response.ok) {
          throw new Error(`Failed to generate draft (status ${response.status})`);
        }

        const reader = response.body?.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        // The stream ends even when drafting fails, so a failure arrives in the
        // payload rather than as a transport error.
        let streamError = "";

        while (reader) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";

          for (const line of lines) {
            if (!line.startsWith("data: ")) continue;
            try {
              const data = JSON.parse(line.slice(6)) as { text?: string; error?: string };
              if (data.error) streamError = data.error;
              else if (data.text) {
                draftText = data.text;
                onText(draftText);
              }
            } catch (err) {
              console.error("Malformed draft stream event:", err);
            }
          }
        }

        if (streamError) throw new Error(streamError);
        if (!draftText.trim()) throw new Error("The model returned an empty draft");
        toast.success("Draft generated");
      } catch (err) {
        const message = (err as Error).message;
        onError(message);
        toast.error(message);
      } finally {
        setGenerating(false);
      }
    },
    [onText, onError],
  );

  return { generating, generate };
}

/**
 * The draft generator wired to a composer's setters: words go into the body,
 * and a failure reads in the form's error line.
 */
export function useComposerAiDraft(
  setBody: (text: string) => void,
  setError: (message: string) => void,
) {
  return useAiDraft(
    useCallback((text: string) => setBody(text), [setBody]),
    useCallback((message: string) => setError(message), [setError]),
  );
}
