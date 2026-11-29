"use client";

import { Paperclip } from "lucide-react";
import { USER_FILE_TARGET } from "@/lib/files/target-tokens";
import { rawFileUrl } from "@/lib/files/urls";
import { formatFileSize } from "@/lib/utils";
import type { MailAttachment } from "./types";

/** The files a message carries, each one a link to its bytes. */
export function MailAttachments({ attachments }: { attachments: MailAttachment[] }) {
  if (attachments.length === 0) return null;

  return (
    <div className="border-border/30 mt-4 flex flex-col gap-0.5 border-t pt-3">
      {attachments.map((file) => (
        <a
          key={file.path}
          href={rawFileUrl(USER_FILE_TARGET, file.path, true)}
          className="hover:bg-accent/60 flex items-center gap-2 rounded px-1 py-1 text-sm transition-colors"
          title={`Download ${file.filename}`}
        >
          <Paperclip className="text-muted-foreground h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{file.filename}</span>
          <span className="text-muted-foreground ml-auto shrink-0 text-xs">
            {formatFileSize(file.size)}
          </span>
        </a>
      ))}
    </div>
  );
}
