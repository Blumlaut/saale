"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, Save } from "lucide-react";
import dynamic from "next/dynamic";
import { useColorMode } from "@/hooks/use-color-mode";
import { useFilesChanged } from "@/hooks/use-files-changed";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { FILE_MODIFIED_HEADER, MAX_PREVIEW_BYTES } from "@/lib/files/config";
import { looksBinary, mimeTypeForName, previewKindFor } from "@/lib/files/mime";
import { fetchRawFile, rawFileUrl } from "@/lib/files/urls";
import { languageFromPath, previewKindFromPath, type PreviewKind } from "@/lib/editor/editor-utils";
import type { MonacoSelection } from "@/components/editor/monaco-view";
import { askSelection, useAskAvailable } from "@/lib/chat/ask-selection";
import { useFileSave } from "./use-file-save";
import { FilePreview } from "./file-preview";
import { FileSkeleton } from "./file-skeleton";
import type { FileEntry } from "@/lib/files/types";

// Monaco touches window at module scope; keep it out of the SSR bundle.
const MonacoView = dynamic(
  () => import("@/components/editor/monaco-view").then((m) => m.MonacoView),
  { ssr: false },
);

type View = "code" | "preview";

/** A file as it stands on disk: the text, the mtime and ETag it was read at. */
type LoadedFile = { text: string; modified: number; etag: string | null };

/**
 * One file's bytes, rendered.
 *
 * Text files open in Monaco, markdown and HTML gain a rendered preview, images
 * and video play inline, a PDF opens in the browser's own viewer, and anything
 * else says it cannot be shown. The bytes arrive through the raw endpoint, which
 * serves executable types as plain text, so an agent-written HTML file is safe to
 * show here.
 *
 * A writable text file is editable: Monaco holds the buffer and Save puts it
 * back, with the mtime it was read at so a file an agent rewrote underneath is a
 * conflict rather than a silent overwrite.
 *
 * The view reads itself again whenever a file may have changed, so a document
 * the chat beside it rewrote shows the new text without the user reloading.
 * Text is replaced only when the editor holds nothing unsaved; typed text is the
 * user's until they save or discard it.
 *
 * The chrome belongs to the host: a sheet in the files page, a tab in the coder
 * panel.
 */
export function FileView({
  target,
  entry,
  initialView = "code",
  onDirtyChange,
  docLinks = false,
}: {
  target: string;
  entry: FileEntry;
  /**
   * Which tab a file opens on. A caller whose page is about reading asks for
   * `preview`; a file that has none still opens in the editor.
   */
  initialView?: "code" | "preview";
  /** Told when the editor starts or stops holding unsaved text. */
  onDirtyChange?: (dirty: boolean) => void;
  /** markdown only: relative links open the linked file in the app. */
  docLinks?: boolean;
}) {
  const mode = useColorMode();
  const [view, setView] = useState<View>("code");
  const [file, setFile] = useState<LoadedFile | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [binaryDetected, setBinaryDetected] = useState(false);
  /** Bumped to fetch media again: a picture redrawn at the same URL stays old. */
  const [revision, setRevision] = useState(0);

  const mimeKind = previewKindFor(entry.name, mimeTypeForName(entry.name));
  const previewKind = previewKindFromPath(entry.path);
  const hasCode = mimeKind === "text";
  const hasPreview = previewKind !== null;
  const tooLarge = entry.size > MAX_PREVIEW_BYTES;
  // The editor needs the text, and so does a rendered markdown or HTML preview.
  const needsText = view === "code" || previewKind === "markdown" || previewKind === "html";
  // Text only, and only once it has arrived: saving a half-loaded file would
  // overwrite the parts that have not come in yet.
  const editable = hasCode && entry.writable && !tooLarge && file !== null && !binaryDetected;
  const filePath = entry.path;

  // Ask hands a marked file selection to the mounted chat composer.
  const askAvailable = useAskAvailable();
  const askFromText = useCallback(
    (text: string) => {
      window.getSelection()?.removeAllRanges();
      askSelection({ path: filePath, text });
    },
    [filePath],
  );
  const askFromMonaco = useCallback(
    (selection: MonacoSelection) => {
      askSelection({ path: filePath, ...selection });
    },
    [filePath],
  );

  const save = useFileSave({
    target,
    path: filePath,
    baseModified: file?.modified ?? null,
    enabled: editable,
    saved: file?.text ?? null,
    // The written file has a new ETag. The next read learns it fresh.
    onSaved: (text, modified) => setFile({ text, modified, etag: null }),
  });

  // A new file: reset state and pick the opening view. Media has no code
  // view; text opens in code even when it can also render. Deps are the file
  // identity, not the entry object, or a list refresh would reset the view.
  useEffect(() => {
    setView(
      initialView === "preview" && hasPreview
        ? "preview"
        : hasCode
          ? "code"
          : hasPreview
            ? "preview"
            : "code",
    );
    setFile(null);
    setError("");
    setBinaryDetected(false);
  }, [target, filePath, hasCode, hasPreview, initialView]);

  useEffect(() => {
    onDirtyChange?.(save.dirty);
  }, [save.dirty, onDirtyChange]);

  // A quiet read, so the text swaps in place instead of the view blanking.
  const reread = useCallback(() => {
    if (save.dirty) return;
    if (!needsText) {
      setRevision((current) => current + 1);
      return;
    }
    if (file === null || tooLarge) return;

    void (async () => {
      try {
        const response = await fetch(rawFileUrl(target, filePath), {
          cache: "no-store",
          ...(file.etag ? { headers: { "If-None-Match": file.etag } } : {}),
        });
        // Unchanged according to the ETag: no body to read or decode.
        if (response.status === 304) return;
        if (!response.ok) return;
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (looksBinary(bytes)) return;
        const text = new TextDecoder().decode(bytes);
        const modified = modifiedOf(response, entry.modified);
        const etag = response.headers.get("etag");
        setFile((current) =>
          current && current.text === text && current.modified === modified && current.etag === etag
            ? current
            : { text, modified, etag },
        );
      } catch (err) {
        console.error("[file-view] failed to re-read the file:", err);
      }
    })();
  }, [save.dirty, needsText, file, tooLarge, target, filePath, entry.modified]);

  useFilesChanged(reread);

  useEffect(() => {
    // A preview reads the text too: markdown and HTML are rendered from it.
    if (!hasCode || tooLarge || !needsText) return;
    if (file !== null) return;

    const controller = new AbortController();
    setLoading(true);
    setError("");

    void (async () => {
      try {
        // `no-store`: a revalidated response would hand back the mtime of the
        // bytes the browser already had, and the save would conflict with a
        // write the editor had read past.
        const response = await fetchRawFile(target, filePath, { signal: controller.signal });
        // The extension says text, so the bytes decide whether it is: a name
        // that lies still gets the refusal rather than a screen of mojibake.
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (looksBinary(bytes)) {
          setBinaryDetected(true);
          return;
        }
        setFile({
          text: new TextDecoder().decode(bytes),
          modified: modifiedOf(response, entry.modified),
          etag: response.headers.get("etag"),
        });
      } catch (err) {
        if (controller.signal.aborted) return;
        console.error("[file-view] failed to read file:", err);
        setError(err instanceof Error ? err.message : "Could not open this file.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();

    return () => controller.abort();
  }, [target, filePath, entry.modified, hasCode, tooLarge, needsText, file]);

  const showSpinner = needsText && !error && file === null && loading;
  const toolbar = (hasCode && hasPreview) || (editable && view === "code");

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {toolbar ? (
        <div className="flex shrink-0 items-center justify-between gap-2">
          {hasCode && hasPreview ? (
            <Tabs value={view} onValueChange={(next) => setView(next as View)}>
              <TabsList className="h-7">
                <TabsTrigger value="code" className="text-xs">
                  Code
                </TabsTrigger>
                <TabsTrigger value="preview" className="text-xs">
                  Preview
                </TabsTrigger>
              </TabsList>
            </Tabs>
          ) : (
            <span />
          )}
          {editable && view === "code" ? (
            <div className="flex items-center gap-2">
              {save.dirty ? (
                <span className="text-muted-foreground hidden text-xs sm:inline" aria-live="polite">
                  Unsaved
                </span>
              ) : null}
              <Button
                size="sm"
                variant={save.dirty ? "default" : "secondary"}
                className="h-7 gap-1.5 px-2 text-xs"
                disabled={!save.dirty || save.saving}
                onClick={save.save}
              >
                {save.saving ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                Save
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {save.error ? <p className="text-destructive text-xs break-words">{save.error}</p> : null}

      {error ? (
        <p className="text-destructive text-sm break-words">{error}</p>
      ) : tooLarge ? (
        <p className="text-muted-foreground text-sm">
          This file is too large to show here. Download it to read it.
        </p>
      ) : binaryDetected ? (
        <p className="text-muted-foreground text-sm">
          This file cannot be shown here. Download it to open it.
        </p>
      ) : view === "preview" && hasPreview ? (
        showSpinner ? (
          <FileSkeleton variant="preview" />
        ) : (
          <FilePreview
            target={target}
            entry={entry}
            kind={previewKind as PreviewKind}
            content={file?.text ?? undefined}
            version={revision}
            docLinks={docLinks}
            {...(askAvailable ? { onAsk: askFromText } : {})}
          />
        )
      ) : view === "code" && hasCode ? (
        // Long lines scroll in this box rather than breaking every token.
        <div className="min-h-0 flex-1 overflow-hidden rounded-md border">
          {showSpinner ? (
            <FileSkeleton />
          ) : (
            <MonacoView
              key={filePath}
              content={file?.text ?? ""}
              language={languageFromPath(filePath)}
              mode={mode}
              readOnly={!editable}
              onContentChange={save.onChange}
              onSave={save.save}
              {...(askAvailable ? { onAskSelection: askFromMonaco } : {})}
            />
          )}
        </div>
      ) : (
        <p className="text-muted-foreground text-sm">
          This file cannot be shown here. Download it to open it.
        </p>
      )}
    </div>
  );
}

/**
 * The mtime the bytes just read were written at, which is what the save is
 * checked against. The listing row is as old as the last listing, so it stands
 * in only when the server sends nothing.
 */
function modifiedOf(response: Response, listed: number): number {
  const reported = Number(response.headers.get(FILE_MODIFIED_HEADER));
  return Number.isFinite(reported) && reported > 0 ? reported : listed;
}
