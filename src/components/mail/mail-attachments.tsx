"use client";

import { useState } from "react";
import { Paperclip } from "lucide-react";
import { USER_FILE_TARGET } from "@/lib/files/target-tokens";
import { rawFileUrl } from "@/lib/files/urls";
import { formatFileSize } from "@/lib/utils";
import type { MailAttachment } from "./types";

/**
 * The files a message carries.
 *
 * A message stores their names and sizes; the bytes are written the first time
 * one of them is opened. Images the body draws itself are shown there, not
 * listed here again.
 */
export function MailAttachments({
  messageId,
  attachments,
}: {
  messageId: string;
  attachments: MailAttachment[];
}) {
  const [files, setFiles] = useState(attachments.filter((file) => !file.contentId));
  const [saving, setSaving] = useState<string | null>(null);

  if (files.length === 0) return null;

  const open = async (file: MailAttachment) => {
    if (file.path) {
      window.location.assign(rawFileUrl(USER_FILE_TARGET, file.path, true));
      return;
    }

    setSaving(file.filename);
    try {
      const response = await fetch(`/api/email/messages/${messageId}/attachments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filenames: [file.filename] }),
      });
      const body = (await response.json()) as { attachments?: MailAttachment[]; error?: string };
      if (!response.ok || !body.attachments) {
        throw new Error(body.error ?? "Could not save the attachment");
      }

      setFiles(body.attachments);
      const saved = body.attachments.find((entry) => entry.filename === file.filename);
      if (saved?.path) window.location.assign(rawFileUrl(USER_FILE_TARGET, saved.path, true));
    } catch (err) {
      console.error(`Failed to open attachment ${file.filename}:`, err);
    } finally {
      setSaving(null);
    }
  };

  return (
    <div className="border-border/30 mt-4 flex flex-col gap-0.5 border-t pt-3">
      {files.map((file) => (
        <button
          key={file.filename}
          type="button"
          onClick={() => void open(file)}
          disabled={saving !== null}
          className="hover:bg-accent/60 flex w-full items-center gap-2 rounded px-1 py-1 text-left text-sm transition-colors disabled:opacity-60"
          title={`Download ${file.filename}`}
        >
          <Paperclip className="text-muted-foreground h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{file.filename}</span>
          <span className="text-muted-foreground ml-auto shrink-0 text-xs">
            {formatFileSize(file.size)}
          </span>
        </button>
      ))}
    </div>
  );
}
