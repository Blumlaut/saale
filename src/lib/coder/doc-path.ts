/**
 * The document a documents page has open.
 *
 * The project page writes the open file into its query string, and the chat a
 * user starts from it reads the same parameter, so the name and the path it
 * holds live here: a page that writes one and a panel that reads the other
 * cannot drift apart.
 *
 * No database or node import: the page and the panel are client components.
 */

import { decodePathSegments } from "@/lib/files/paths";

/** The query parameter a documents page carries its open file in. */
export const DOC_PARAM = "doc";

/**
 * The query string that carries an open document, for a link into a chat.
 *
 * Empty when nothing is open, so a link built with it stays a plain path.
 */
export function docQuery(doc: string | null): string {
  return doc ? `?${DOC_PARAM}=${encodeURIComponent(doc)}` : "";
}

/**
 * A document's absolute path.
 *
 * The query string may hold the path relative to the workspace root, because
 * that is what a chat types and a row shows; the file API answers with absolute
 * paths, so a lookup goes through this. Both forms stay valid.
 */
export function documentPath(root: string, doc: string): string {
  return doc.startsWith("/") ? doc : `${root}/${doc}`;
}

/**
 * The route a link inside a document points to, or null when the link is not
 * a file the document can point at.
 *
 * The preview is what the link comes from, so the link resolves against the
 * document's own folder. Anything the document cannot point at — external
 * URLs, in-page anchors, root-relative paths, folders — stays the browser's
 * link. Percent-escapes in the href are decoded, so a file named "q2 review.md"
 * resolves the same way the preview resolves its images. The resolved path goes
 * into the query string as an absolute path.
 */
export function docLinkHref(pathname: string, document: string, href: string): string | null {
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith("#")) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return null;
  const [path] = trimmed.split(/[#?]/);
  const clean = decodePathSegments(path?.trim() ?? "");
  // A trailing slash says the folder itself, which a document cannot open.
  if (!clean || clean.startsWith("/") || clean.endsWith("/")) return null;

  const base = document.includes("/") ? document.slice(0, document.lastIndexOf("/")) : "";
  const segments = base.split("/").filter(Boolean);
  let pushed = false;
  for (const part of clean.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      segments.pop();
      continue;
    }
    segments.push(part);
    pushed = true;
  }
  if (!pushed || segments.length === 0) return null;

  return `${pathname}${docQuery(`/${segments.join("/")}`)}`;
}
