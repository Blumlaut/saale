/**
 * Sanitize HTML content from email messages to prevent XSS, CSS injection,
 * and other client-side attacks.
 *
 * Uses DOMPurify with a whitelist tuned for safe email rendering:
 * - Strips <script>, event handlers, javascript: URLs, <iframe>
 * - Strips dangerous CSS properties (expression, url, behavior, -moz-binding)
 * - Allows standard email formatting: tables, images, inline styles, links
 *
 * Post-processing adds extra safety: CSS sanitization and link hardening.
 */
import DOMPurify from "dompurify";
import { JSDOM } from "jsdom";
import { mailAttachmentsFrom } from "@/lib/email/attachments";
import { rawFileUrl } from "@/lib/files/urls";
import { USER_FILE_TARGET } from "@/lib/files/target-tokens";

// Initialize DOMPurify with a JSDOM window (required in Node.js environments)
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSDOM window is compatible at runtime
const jsdomWindow = new JSDOM("<!DOCTYPE html>").window as any;
const purify = DOMPurify(jsdomWindow);

/**
 * Post-process sanitized HTML to harden against CSS injection and link attacks.
 * DOMPurify handles structural XSS; this catches CSS-level attacks and hardens links.
 */
function postProcess(html: string): string {
  // Parse into a DOM for manipulation
  const doc = new jsdomWindow.DOMParser().parseFromString(html, "text/html");

  // Strip dangerous CSS from inline styles
  const styledElements = doc.querySelectorAll("[style]");
  for (const el of Array.from(styledElements) as Element[]) {
    const style = el.getAttribute("style");
    if (style) {
      const safe = style
        .replace(/expression\s*\([^)]*\)/gi, "")
        .replace(/url\s*\(\s*['"]?\s*(?!(?:https?:|data:image\/))[^)]*\)/gi, "")
        .replace(/behavior\s*:[^;]*/gi, "")
        .replace(/-moz-binding\s*:[^;]*/gi, "")
        .replace(/javascript\s*:[^;]*/gi, "")
        .replace(/vbscript\s*:[^;]*/gi, "");
      el.setAttribute("style", safe);
    }
  }

  // Harden links: block dangerous protocols, set safe target/rel
  const links = doc.querySelectorAll("a[href]");
  for (const link of Array.from(links) as Element[]) {
    const href = link.getAttribute("href") ?? "";
    const protocol = href.trim().split(":")[0]?.toLowerCase();

    if (protocol === "javascript" || protocol === "vbscript" || protocol === "data") {
      link.removeAttribute("href");
    } else {
      link.setAttribute("target", "_blank");
      link.setAttribute("rel", "noopener noreferrer");
    }
  }

  // A background is a picture or nothing: a url a browser cannot fetch is dropped.
  const backgrounds = doc.querySelectorAll("[background]");
  for (const el of Array.from(backgrounds) as Element[]) {
    const value = (el.getAttribute("background") ?? "").trim();
    if (!/^(https?:|data:image\/|cid:)/i.test(value)) el.removeAttribute("background");
  }

  // Strip bgcolor attributes. they survive CSS overrides and cause
  // unreadable text in dark mode (e.g. white bg with light text)
  const allElements = doc.querySelectorAll("[bgcolor]");
  for (const el of Array.from(allElements) as Element[]) {
    el.removeAttribute("bgcolor");
  }

  // Get just the body content (not the full document)
  const inner = doc.body.innerHTML;
  // Wrap in a container div for theme-aware CSS scoping (see globals.css .email-content)
  return inner ? `<div class="email-content">${inner}</div>` : "";
}

/**
 * Sanitize raw HTML from an email message body.
 *
 * Returns `null` when input is empty/null, otherwise returns sanitized HTML string.
 */
export function sanitizeEmailHtml(html: string | null | undefined): string | null {
  if (!html) return null;

  const options = {
    // Allow standard email formatting elements
    ADD_TAGS: [
      "table",
      "thead",
      "tbody",
      "tfoot",
      "tr",
      "td",
      "th",
      "caption",
      "colgroup",
      "col",
      "div",
      "span",
      "p",
      "br",
      "hr",
      "ul",
      "ol",
      "li",
      "dl",
      "dt",
      "dd",
      "blockquote",
      "pre",
      "code",
      "img",
      "a",
      "b",
      "i",
      "u",
      "s",
      "strike",
      "sub",
      "sup",
      "strong",
      "em",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "font",
      "small",
      "big",
      "abbr",
      "cite",
      "mark",
    ],

    // Allow safe attributes used in email formatting
    ADD_ATTR: [
      "border",
      "background",
      "cellpadding",
      "cellspacing",
      "colspan",
      "rowspan",
      "bgcolor",
      "width",
      "height",
      "align",
      "valign",
      "href",
      "target",
      "rel",
      "src",
      "alt",
      "title",
      "style",
      "class",
      "id",
      "color",
      "face",
      "size",
      "lang",
      "dir",
      "type",
      "start",
      "data-*",
    ],

    // Forbid dangerous elements entirely
    FORBID_TAGS: [
      "iframe",
      "frame",
      "frameset",
      "object",
      "embed",
      "applet",
      "script",
      "style",
      "link",
      "meta",
      "base",
      "form",
      "input",
      "button",
      "select",
      "textarea",
      "label",
    ],

    // Strip xmlns attributes (XML injection)
    FORBID_ATTR: ["xmlns", "xmlns:xlink"],

    // Sanitize DOM to prevent id/class injection attacks
    SANITIZE_DOM: true,

    // Return string (default). post-processing handles the rest
    RETURN_DOM_FRAGMENT: false,
  };

  // Phase 1: DOMPurify structural sanitization
  const sanitized = purify.sanitize(html, options);
  if (!sanitized) return null;

  // Phase 2: Post-processing for CSS and link hardening
  const hardened = postProcess(sanitized as string);
  if (!hardened) return null;
  // A second pass over the serialized form catches markup a re-parse reveals.
  return (purify.sanitize(hardened, options) as string) || null;
}

/**
 * The mark a stored body carries.
 *
 * A body written before inline images were kept lost the images a mail painted
 * its cells with, and no header shows that; the mark does, so the body is read
 * once more and kept again.
 */
const BODY_MARK = "<!--body:2-->";

/** The html a message keeps: cleaned, and marked as one read by this build. */
export function storedBodyHtml(html: string | null | undefined): string | null {
  const clean = sanitizeEmailHtml(html);
  return clean ? `${BODY_MARK}${clean}` : null;
}

/**
 * Whether a stored body has to be read from the mail server again: it was kept
 * by an older build, or it names inline images the message never stored.
 */
export function bodyNeedsRead(html: string | null | undefined, attachments: unknown): boolean {
  if (!html) return false;
  return !html.startsWith(BODY_MARK) || needsInlineImages(html, attachments);
}

/** The id an html source names a file by: no scheme, no angle brackets. */
export function inlineImageId(source: string): string {
  const id = source.replace(/^cid:/i, "").replace(/^</, "").replace(/>$/, "").trim();
  // Some senders percent-encode the @ of an id in the body and not in the header.
  try {
    return decodeURIComponent(id).toLowerCase();
  } catch {
    return id.toLowerCase();
  }
}

/** The inline image ids an html body names, once each. */
export function inlineImageIds(html: string | null | undefined): string[] {
  if (!html) return [];
  const found = html.match(/cid:[^"'"\s>)]+/gi) ?? [];
  return [...new Set(found.map((source) => inlineImageId(source)))];
}

/**
 * Point a body's inline images at the files the message wrote.
 *
 * A mail names an inline image `cid:...`, which a browser cannot fetch. The
 * bytes are the message's own attachments, so the source becomes their url.
 * Images still without a file are left alone: the reader says so.
 */
export function resolveInlineImages(
  html: string | null | undefined,
  attachments: unknown,
): string | null {
  if (!html) return null;

  const unmarked = html.startsWith(BODY_MARK) ? html.slice(BODY_MARK.length) : html;
  if (!/cid:/i.test(unmarked)) return unmarked;

  const paths = new Map<string, string>();
  for (const file of mailAttachmentsFrom(attachments)) {
    if (file.contentId && file.path) paths.set(inlineImageId(file.contentId), file.path);
  }
  if (paths.size === 0) return unmarked;

  const doc = new jsdomWindow.DOMParser().parseFromString(unmarked, "text/html");
  // An image is an <img>, or the background a table cell is painted with.
  for (const element of Array.from(doc.querySelectorAll("img[src], [background]")) as Element[]) {
    const attribute = element.hasAttribute("src") ? "src" : "background";
    const source = element.getAttribute(attribute) ?? "";
    if (!/^cid:/i.test(source)) continue;
    const path = paths.get(inlineImageId(source));
    if (path) element.setAttribute(attribute, rawFileUrl(USER_FILE_TARGET, path));
  }

  return doc.body.innerHTML || null;
}

/**
 * Whether a body names inline images the message has not been read for.
 *
 * A body stored before its images were kept names ids the row does not know,
 * and one read is enough: the ids are what a read writes down.
 */
export function needsInlineImages(html: string | null | undefined, attachments: unknown): boolean {
  const ids = inlineImageIds(html);
  if (ids.length === 0) return false;

  const known = new Set(
    mailAttachmentsFrom(attachments)
      .filter((file) => file.contentId)
      .map((file) => inlineImageId(file.contentId as string)),
  );
  return ids.some((id) => !known.has(id));
}
