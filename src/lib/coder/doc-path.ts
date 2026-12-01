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
 * The query string holds the path relative to the workspace root, because that
 * is what a chat types and a row shows; the file API answers with absolute
 * paths, so a lookup goes through this.
 */
export function documentPath(root: string, doc: string): string {
  return doc.startsWith("/") ? doc : `${root}/${doc}`;
}
