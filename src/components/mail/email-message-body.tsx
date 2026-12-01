"use client";

import { useEffect, useRef, useState } from "react";
import type { EmailMessageDetail } from "./types";
import { MailAttachments } from "./mail-attachments";

/** What a body's own markup turned out to draw, once the browser has tried. */
type BodyState = "drawn" | "empty" | "images-failed";

/**
 * How the html body rendered: images that never arrived leave a mail blank, so
 * the reader is told instead of showing an empty pane.
 */
function useHtmlBodyState(html: string | null | undefined) {
  const element = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<BodyState>("drawn");

  useEffect(() => {
    const container = element.current;
    if (!container || !html) return;
    setState("drawn");

    const images = Array.from(container.querySelectorAll("img"));
    const watched: HTMLImageElement[] = [];
    let broken = 0;

    const failed = () => {
      broken += 1;
      if (broken === images.length) setState("images-failed");
    };

    for (const image of images) {
      if (image.complete && image.naturalWidth === 0) {
        failed();
        continue;
      }
      image.addEventListener("error", failed, { once: true });
      watched.push(image);
    }

    // A shell with no words and nothing to look at is what an unrendered
    // message looks like.
    const frame = requestAnimationFrame(() => {
      if ((container.textContent ?? "").trim() === "" && images.length === 0) setState("empty");
    });

    return () => {
      cancelAnimationFrame(frame);
      for (const image of watched) image.removeEventListener("error", failed);
    };
  }, [html]);

  return { element, state };
}

/**
 * A message's content, as sent when it has HTML and as plain text otherwise,
 * followed by the files it carries.
 */
export function EmailMessageBody({ message }: { message: EmailMessageDetail }) {
  const { element, state } = useHtmlBodyState(message.bodyHtml);
  // A body of spaces and newlines is no body at all.
  const text = (message.bodyText || message.bodyPreview || "").trim()
    ? (message.bodyText || message.bodyPreview)?.trim()
    : null;

  return (
    <>
      <div data-testid="mail-body">
        {message.bodyHtml ? (
          <div
            ref={element}
            className="max-w-none break-words [&_img]:max-w-full [&_table]:max-w-full"
            dangerouslySetInnerHTML={{ __html: message.bodyHtml }}
          />
        ) : text ? (
          <pre className="text-sm break-words whitespace-pre-wrap">{text}</pre>
        ) : (
          <p data-testid="mail-body-note" className="text-muted-foreground text-xs">
            This message has nothing to show.
          </p>
        )}

        {message.bodyHtml && state === "images-failed" && (
          <>
            <p data-testid="mail-body-note" className="text-muted-foreground mt-2 text-xs">
              The images in this message did not load.
              {text ? " What it says in words follows." : ""}
            </p>
            {text && <pre className="mt-2 text-sm break-words whitespace-pre-wrap">{text}</pre>}
          </>
        )}
        {message.bodyHtml && state === "empty" && (
          <p data-testid="mail-body-note" className="text-muted-foreground text-xs">
            This message arrived with nothing in it to show.
          </p>
        )}
      </div>

      <MailAttachments
        key={message.id}
        messageId={message.id}
        attachments={message.attachments ?? []}
      />
    </>
  );
}
