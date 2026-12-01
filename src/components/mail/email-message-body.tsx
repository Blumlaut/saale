"use client";

import type { EmailMessageDetail } from "./types";
import { MailAttachments } from "./mail-attachments";

/**
 * A message's content, as sent when it has HTML and as plain text otherwise,
 * followed by the files it carries.
 */
export function EmailMessageBody({ message }: { message: EmailMessageDetail }) {
  return (
    <>
      {message.bodyHtml ? (
        <div
          className="max-w-none break-words [&_img]:max-w-full [&_table]:max-w-full"
          dangerouslySetInnerHTML={{ __html: message.bodyHtml }}
        />
      ) : (
        <pre className="text-sm break-words whitespace-pre-wrap">
          {message.bodyText || message.bodyPreview}
        </pre>
      )}
      <MailAttachments
        key={message.id}
        messageId={message.id}
        attachments={message.attachments ?? []}
      />
    </>
  );
}
