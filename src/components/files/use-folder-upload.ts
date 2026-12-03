"use client";

import { useCallback, useState } from "react";
import { toast } from "sonner";
import { MAX_UPLOAD_FILES } from "@/lib/files/config";
import { broadcastFilesChanged } from "@/lib/files/events";
import { uploadFile, type UploadFailure, type UploadProgress } from "@/lib/files/upload-client";

/** What the upload endpoints reported, one entry per file that did not land. */
type UploadSkipped = { name: string; reason: UploadFailure; message: string };
type UploadOutcome =
  { ok: true; uploaded: string[]; skipped: UploadSkipped[] } | { ok: false; message: string };

/**
 * Say what happened to an upload.
 *
 * Module-level on purpose: the conflict case offers a retry that reports itself
 * again, and a component-scoped callback cannot reference itself.
 */
function reportUpload(
  files: File[],
  outcome: UploadOutcome,
  retry: (files: File[]) => Promise<UploadOutcome>,
  report: (message: string) => void,
): void {
  if (!outcome.ok) {
    report(outcome.message);
    return;
  }

  // Replacing a file an agent may be working in is never implicit: the server
  // reports the conflicts and this offers the one way to force it.
  const conflicts = outcome.skipped.filter((skip) => skip.reason === "exists");
  if (conflicts.length > 0) {
    const what = conflicts.length === 1 ? "1 file" : `${conflicts.length} files`;
    toast.warning(`${what} already ${conflicts.length === 1 ? "exists" : "exist"} here`, {
      description: "Nothing was replaced.",
      action: {
        label: "Overwrite",
        onClick: () => void retry(files).then((next) => reportUpload(files, next, retry, report)),
      },
    });
  } else if (outcome.uploaded.length > 0) {
    toast.success(
      `Uploaded ${outcome.uploaded.length} file${outcome.uploaded.length === 1 ? "" : "s"}`,
    );
  }

  const rejected = outcome.skipped.filter((skip) => skip.reason !== "exists");
  if (rejected.length > 0) {
    report(rejected.map((skip) => `${skip.name}: ${skip.message}`).join(" "));
  }
}

/**
 * Sending a batch of files into one folder, with its progress and its report.
 *
 * The file browser and a documents project both take a drop onto a folder, so
 * the loop, the conflict prompt and the progress bar's readings live here once.
 * Files go one at a time: the workspace is a folder the user is watching, and a
 * batch that streams in order is easier to follow than one bar for four files
 * moving together.
 */
export function useFolderUpload({
  target,
  dir,
  onUploaded,
  onError,
}: {
  /** Workspace token: `user`. */
  target: string;
  /** The folder the files land in, absolute. */
  dir: string;
  /**
   * Extra work once the batch has landed, such as dropping the selection. The
   * folder itself reads again through the broadcast, which every view hears.
   */
  onUploaded?: (() => void | Promise<void>) | undefined;
  /** What failed besides the toast, for a page that keeps its own error line. */
  onError?: ((message: string) => void) | undefined;
}): {
  upload: (files: File[], options?: { overwrite?: boolean }) => Promise<boolean>;
  uploadProgress: UploadProgress | null;
} {
  const [uploadProgress, setUploadProgress] = useState<UploadProgress | null>(null);

  const report = useCallback(
    (message: string) => {
      onError?.(message);
      toast.error(message);
    },
    [onError],
  );

  const apply = useCallback(
    async (files: File[], overwrite: boolean): Promise<UploadOutcome> => {
      if (files.length === 0) return { ok: true, uploaded: [], skipped: [] };
      if (files.length > MAX_UPLOAD_FILES) {
        return { ok: false, message: `Upload at most ${MAX_UPLOAD_FILES} files at a time` };
      }

      const uploaded: string[] = [];
      const skipped: UploadSkipped[] = [];

      try {
        for (const [position, file] of files.entries()) {
          const result = await uploadFile(file, {
            target,
            dir,
            overwrite,
            batch: { index: position + 1, count: files.length },
            onProgress: setUploadProgress,
          });
          if (result.ok) uploaded.push(result.name);
          else skipped.push({ name: result.name, reason: result.reason, message: result.message });
        }
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : "Upload failed." };
      } finally {
        setUploadProgress(null);
      }

      // A batch writes files other views are listing: the rail, the panel, the
      // reader all hear about it here.
      broadcastFilesChanged();
      if (onUploaded) await onUploaded();
      return { ok: true, uploaded, skipped };
    },
    [target, dir, onUploaded],
  );

  const retry = useCallback((files: File[]) => apply(files, true), [apply]);

  const upload = useCallback(
    async (files: File[], options: { overwrite?: boolean } = {}) => {
      if (files.length === 0) return false;
      const outcome = await apply(files, options.overwrite ?? false);
      reportUpload(files, outcome, retry, report);
      return outcome.ok;
    },
    [apply, retry, report],
  );

  return { upload, uploadProgress };
}
