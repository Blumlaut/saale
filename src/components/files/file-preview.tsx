"use client";

/**
 * Rendered previews for files the editor cannot show as text (images, video,
 * PDF) and for the rendered form of markdown and HTML. Media streams from the
 * raw endpoint; markdown and HTML use the text the viewer already fetched; a
 * PDF is read into an object URL so the browser's viewer can show it. The raw
 * endpoint serves executable types as plain text and marks the response
 * no-cache, so all of them stay inert and fresh.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { MarkdownRenderer } from "@/components/chat/markdown-renderer";
import { DomSelectionChip } from "@/components/shared/dom-selection-chip";
import { ASK_SELECTION_CHIP } from "@/components/shared/selection-chip";
import { docLinkHref } from "@/lib/coder/doc-path";
import { decodePathSegments } from "@/lib/files/paths";
import { fetchRawFile, rawFileUrl } from "@/lib/files/urls";
import type { FileEntry } from "@/lib/files/types";

export interface FilePreviewProps {
  target: string;
  entry: FileEntry;
  /** What the preview renders; media, pdf and markdown | html alike. */
  kind: "image" | "video" | "markdown" | "html" | "pdf";
  /** markdown | html — the text the viewer already fetched. */
  content?: string | undefined;
  /** Bumped when the file may have changed, so media is fetched again. */
  version?: number | undefined;
  /** markdown only: relative links open the linked file in the app. */
  docLinks?: boolean | undefined;
  /** markdown only: asks about marked text; the pill only shows when given. */
  onAsk?: ((text: string) => void) | undefined;
}

export function FilePreview({
  target,
  entry,
  kind,
  content,
  version,
  docLinks,
  onAsk,
}: FilePreviewProps) {
  if (kind === "image" || kind === "video") {
    // Its own scroller: a wide media file pans instead of stretching the
    // sheet.
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto rounded-md border p-3">
        {kind === "image" ? (
          // eslint-disable-next-line @next/next/no-img-element -- raw endpoint URL, sized by the container
          <img
            src={rawFileUrl(target, entry.path, false, version)}
            alt={entry.name}
            className="max-h-full max-w-full object-contain"
          />
        ) : (
          <video
            src={rawFileUrl(target, entry.path, false, version)}
            controls
            className="max-h-full max-w-full"
          />
        )}
      </div>
    );
  }
  if (kind === "markdown")
    return (
      <MarkdownPreview
        target={target}
        entry={entry}
        content={content}
        docLinks={docLinks}
        onAsk={onAsk}
      />
    );
  if (kind === "pdf") return <PdfPreview target={target} entry={entry} version={version} />;
  // html — sandboxed without scripts, so a page can only show itself
  return (
    <div className="min-h-0 flex-1 overflow-hidden rounded-md border">
      <iframe
        title={entry.name}
        sandbox=""
        srcDoc={content ?? ""}
        className="h-full w-full border-0 bg-white"
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  PDF                                                                */
/* ------------------------------------------------------------------ */

/**
 * A PDF, handed to the viewer the browser already ships.
 *
 * The bytes arrive as an object URL so a refusal from the server ("too large to
 * preview") lands in the panel as a sentence; a frame pointed straight at the
 * endpoint would render whatever the refusal body happens to be.
 */
function PdfPreview({
  target,
  entry,
  version,
}: {
  target: string;
  entry: FileEntry;
  version?: number | undefined;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | null = null;
    setUrl(null);
    setError("");

    void (async () => {
      try {
        // `no-store`, like the editor's read: a revalidated response is a 304
        // with no bytes on it.
        const response = await fetchRawFile(target, entry.path, {
          version,
          signal: controller.signal,
        });
        objectUrl = URL.createObjectURL(await response.blob());
        setUrl(objectUrl);
      } catch (err) {
        if (controller.signal.aborted) return;
        console.error("[file-preview] failed to read pdf:", err);
        setError(err instanceof Error ? err.message : "Could not open this file.");
      }
    })();

    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [target, entry.path, version]);

  if (error) return <p className="text-destructive text-sm break-words">{error}</p>;
  return (
    <div className="min-h-0 flex-1 overflow-hidden rounded-md border">
      {url ? (
        // Chrome blocks its PDF viewer inside sandboxed iframes. The bytes are
        // application/pdf with nosniff, so nothing in the frame executes.
        <iframe title={entry.name} src={url} className="h-full w-full border-0 bg-white" />
      ) : (
        <div className="flex h-full items-center justify-center">
          <Loader2 className="text-muted-foreground h-5 w-5 animate-spin" />
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Markdown                                                           */
/* ------------------------------------------------------------------ */

function MarkdownPreview({
  target,
  entry,
  content,
  docLinks = false,
  onAsk,
}: {
  target: string;
  entry: FileEntry;
  content?: string | undefined;
  docLinks?: boolean | undefined;
  onAsk?: ((text: string) => void) | undefined;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const scrollerRef = useRef<HTMLDivElement | null>(null);

  // Stable across renders: a new resolver would rebuild every image.
  const resolveImageSrc = useCallback(
    (src: string | Blob | undefined) => resolveLocalPreviewImage(src, target, entry.path),
    [target, entry.path],
  );
  // A relative link in the document is a link to another file in the same
  // folder, so it opens that file in place rather than on a page that 404s.
  const resolveLinkHref = useCallback(
    (href: string) => (docLinks ? docLinkHref(pathname, entry.path, href) : null),
    [docLinks, pathname, entry.path],
  );
  const onNavigateLink = useCallback((route: string) => router.push(route), [router]);
  return (
    <div className="relative flex min-h-0 flex-1">
      <div ref={scrollerRef} className="min-h-0 min-w-0 flex-1 overflow-y-auto rounded-md border">
        <MarkdownRenderer
          content={content ?? ""}
          hardBreaks
          resolveImageSrc={resolveImageSrc}
          {...(docLinks ? { resolveLinkHref, onNavigateLink } : {})}
          className="p-4"
        />
      </div>
      {onAsk ? (
        <DomSelectionChip containerRef={scrollerRef} chip={ASK_SELECTION_CHIP} onSelect={onAsk} />
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Markdown local images                                              */
/* ------------------------------------------------------------------ */

/**
 * Where a preview's image `src` points: a relative reference resolves against
 * the raw endpoint, so a page's `![diagram](./diagrams/x.png)` renders.
 * Absolute, remote, data: and unresolvable paths pass through.
 */
function resolveLocalPreviewImage(
  src: string | Blob | undefined,
  target: string,
  filePath: string,
): string | undefined {
  // A non-string src is not a path we can resolve, and <img> takes none.
  if (typeof src !== "string") return undefined;
  if (!src) return src;
  const trimmed = src.trim();
  if (
    !trimmed ||
    trimmed.startsWith("data:") ||
    trimmed.startsWith("blob:") ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("/") ||
    /^[a-z]+:\/\//i.test(trimmed)
  ) {
    return src;
  }
  const baseDir = filePath.includes("/") ? filePath.slice(0, filePath.lastIndexOf("/")) : "";
  const combined = baseDir ? `${baseDir}/${trimmed.replace(/^\.\//, "")}` : trimmed;
  const resolvedPath = decodePathSegments(combined);
  if (resolvedPath.split("/").some((segment) => segment === "..")) return src;
  return rawFileUrl(target, resolvedPath);
}
