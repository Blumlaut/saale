/**
 * Web page fetcher with browser TLS fingerprinting and content extraction.
 *
 * Uses wreq-js for browser-grade TLS/HTTP2 impersonation and defuddle for
 * clean article/content extraction. Inspired by pi-smart-fetch (MIT licensed).
 *
 * Unlike pi-smart-fetch this is a plain library module. no Pi TUI or
 * extension API dependencies.
 */

import { Defuddle } from "defuddle/node";
import { fetchRedditUrl, isRedditHost } from "./reddit";
import { fetchPinned, isRedirectStatus, resolvePublicUrl, SsrfBlockedError } from "./ssrf";

// Lazy-load wreq-js to avoid native module errors during Next.js SSR
let wreqFetch: typeof import("wreq-js").fetch | null = null;
let wreqLoadError: string | null = null;

async function loadWreq() {
  if (wreqFetch || wreqLoadError) {
    return;
  }
  try {
    const mod = await import("wreq-js");
    wreqFetch = mod.fetch;
  } catch (err) {
    wreqLoadError = err instanceof Error ? err.message : String(err);
  }
}

// ─── Defaults ──────────────────────────────────────────────────

const DEFAULT_BROWSER = "chrome_145";
const DEFAULT_OS = "windows";
const DEFAULT_MAX_CHARS = 50_000;
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_ACCEPT_LANGUAGE = "en-US,en;q=0.9";
const MAX_REDIRECTS = 5;

/**
 * Page titles served by bot-block interstitials that still return HTTP 200.
 * Observed with Reddit ("Welcome to Reddit" JS shell). returning such a
 * shell as successful content would feed the LLM a wall of CSS.
 */
const BOT_BLOCK_TITLES = new Set(["Welcome to Reddit", "Reddit - The heart of the internet"]);

// ─── Types ─────────────────────────────────────────────────────

export type FetchFormat = "markdown" | "html" | "text" | "json" | "raw";

export interface FetchOptions {
  /** URL to fetch (http/https only) */
  url: string;
  /** Browser profile for TLS fingerprinting */
  browser?: string | undefined;
  /** OS profile for fingerprinting */
  os?: string | undefined;
  /** Custom HTTP headers */
  headers?: Record<string, string> | undefined;
  /** Maximum characters to return */
  maxChars?: number | undefined;
  /** Request timeout in milliseconds */
  timeoutMs?: number | undefined;
  /** Client-side redirects to follow before giving up */
  maxRedirects?: number | undefined;
  /** Output format */
  format?: FetchFormat | undefined;
  /** Strip image references from output */
  removeImages?: boolean | undefined;
  /** Include replies/comments */
  includeReplies?: boolean | "extractors" | undefined;
  /** Proxy URL */
  proxy?: string | undefined;
}

export interface FetchResult {
  /** Original URL requested */
  url: string;
  /** Final URL after redirects */
  finalUrl: string;
  /** HTTP status code */
  statusCode: number;
  /** MIME type */
  mimeType: string | undefined;
  /** Content length */
  contentLength: number | undefined;
  /** Title extracted from the page */
  title: string | undefined;
  /** Author extracted from the page */
  author: string | undefined;
  /** Description / excerpt */
  description: string | undefined;
  /** Site name */
  siteName: string | undefined;
  /** Published date */
  publishedDate: string | undefined;
  /** Extracted content in the requested format */
  content: string;
  /** Output format */
  format: FetchFormat;
}

export interface FetchError {
  /** Error message */
  error: string;
  /** Error code for programmatic handling */
  code: string;
  /** Phase where the error occurred */
  phase: string;
  /** Whether the request might succeed on retry */
  retryable: boolean;
  /** Original URL */
  url: string;
  /** Final URL (if redirects occurred) */
  finalUrl: string | undefined;
  /** HTTP status code (if available) */
  statusCode: number | undefined;
}

export type FetchOutput = FetchResult | FetchError;

// ─── Helpers ───────────────────────────────────────────────────

function resolveAcceptHeader(format: FetchFormat): string {
  switch (format) {
    case "html":
      return "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
    case "json":
      return "application/json,*/*;q=0.8";
    default:
      return "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
  }
}

function normalizeContentType(raw: string): string | undefined {
  if (!raw) return undefined;
  const match = raw.match(/^([^;]+)/);
  return match && match[1] ? match[1].trim().toLowerCase() : undefined;
}

function rawFetchResult(
  url: string,
  finalUrl: string,
  statusCode: number,
  contentType: string,
  rawBody: string,
  maxChars: number,
  format: FetchFormat,
): FetchResult {
  return {
    url,
    finalUrl,
    statusCode,
    mimeType: normalizeContentType(contentType),
    contentLength: rawBody.length,
    title: undefined,
    author: undefined,
    description: undefined,
    siteName: undefined,
    publishedDate: undefined,
    content: truncateContent(rawBody, maxChars),
    format,
  };
}

function isTextualContentType(contentType: string): boolean {
  const normalized = contentType.toLowerCase();
  return (
    normalized.startsWith("text/") ||
    normalized.includes("html") ||
    normalized.includes("xml") ||
    normalized.includes("json") ||
    normalized.includes("javascript") ||
    normalized.includes("markdown")
  );
}

function isJsonResponse(contentType: string, body: string): boolean {
  const normalized = contentType.toLowerCase();
  if (normalized.includes("application/json")) return true;
  if (normalized.includes("text/json")) return true;
  try {
    JSON.parse(body.slice(0, 8192));
    return true;
  } catch {
    return false;
  }
}

function extractClientSideRedirect(html: string, baseUrl: string): string | null {
  const metaRefresh = html.match(
    /<meta\s+http-equiv=["']?refresh["']?\s+content=["']?\d+;\s*url=(.*?)["']?/i,
  );
  if (metaRefresh && metaRefresh[1]) {
    const url = metaRefresh[1].trim();
    try {
      return new URL(url, baseUrl).href;
    } catch {
      return null;
    }
  }

  const jsRedirect = html.match(/window\.location(?:\.href)?\s*=\s*["'](.*?)["']/i);
  if (jsRedirect && jsRedirect[1]) {
    const url = jsRedirect[1].trim();
    try {
      return new URL(url, baseUrl).href;
    } catch {
      return null;
    }
  }

  return null;
}

function truncateContent(content: string, maxChars: number): string {
  if (content.length <= maxChars) return content;
  return content.slice(0, maxChars) + "\n\n... [truncated]";
}

// ─── Core fetch logic ──────────────────────────────────────────

/**
 * Fetch a URL with browser TLS fingerprinting and extract clean content.
 */
export async function fetchUrl(options: FetchOptions): Promise<FetchOutput> {
  const browser = options.browser ?? DEFAULT_BROWSER;
  const os = options.os ?? DEFAULT_OS;
  const format = options.format ?? "markdown";
  const maxChars = options.maxChars ?? DEFAULT_MAX_CHARS;
  const removeImages = options.removeImages ?? false;
  const includeReplies =
    options.includeReplies ?? (options.includeReplies === false ? false : "extractors");
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRedirects = options.maxRedirects ?? MAX_REDIRECTS;

  // Validate URL
  let parsed: URL;
  try {
    parsed = new URL(options.url);
  } catch {
    return {
      error: `Invalid URL: ${options.url}`,
      code: "invalid_url",
      phase: "validation",
      retryable: false,
      url: options.url,
      finalUrl: undefined,
      statusCode: undefined,
    };
  }

  if (!["http:", "https:"].includes(parsed.protocol)) {
    return {
      error: `Only http/https URLs supported, got ${parsed.protocol}`,
      code: "unsupported_protocol",
      phase: "validation",
      retryable: false,
      url: options.url,
      finalUrl: undefined,
      statusCode: undefined,
    };
  }

  // Reddit network-blocks this server's IP (403 on .json, JS shell on
  // HTML). Route Reddit URLs through the Arctic Shift archive path.
  if (isRedditHost(parsed.hostname)) {
    return fetchRedditUrl(parsed.href, { maxChars });
  }

  return fetchWithRedirects(
    {
      url: parsed.href,
      browser,
      os,
      format,
      maxChars,
      removeImages,
      includeReplies,
      timeoutMs,
      maxRedirects,
      headers: options.headers,
      proxy: options.proxy,
    },
    0,
  );
}

interface ResolvedFetchOptions {
  url: string;
  browser: string;
  os: string;
  format: FetchFormat;
  maxChars: number;
  removeImages: boolean;
  includeReplies: boolean | "extractors";
  timeoutMs: number;
  maxRedirects: number;
  headers?: Record<string, string> | undefined;
  proxy?: string | undefined;
}

async function fetchWithRedirects(
  opts: ResolvedFetchOptions,
  redirectCount: number,
): Promise<FetchOutput> {
  const {
    url,
    browser,
    os,
    format,
    maxChars,
    removeImages,
    includeReplies,
    timeoutMs,
    maxRedirects,
    headers,
    proxy,
  } = opts;

  const requestHeaders: Record<string, string> = {
    Accept: resolveAcceptHeader(format),
    "Accept-Language": DEFAULT_ACCEPT_LANGUAGE,
    ...(headers ?? {}),
  };

  await loadWreq();
  const useFallback = !wreqFetch;

  // Manual redirect hops: every target is vetted before it is requested.
  // wreq-js pins the vetted addresses so DNS cannot change under us.
  let currentUrl = url;
  let hops = 0;
  let response: Response;
  try {
    for (;;) {
      let addresses: string[];
      try {
        addresses = (await resolvePublicUrl(currentUrl)).addresses;
      } catch (err) {
        if (err instanceof SsrfBlockedError) {
          return {
            error: err.message,
            code: "blocked_host",
            phase: "validation",
            retryable: false,
            url: opts.url,
            finalUrl: undefined,
            statusCode: undefined,
          };
        }
        // Resolver hiccups and parse failures are network errors: retryable, not blocked.
        throw err;
      }
      if (useFallback) {
        response = await fetchPinned(
          currentUrl,
          {
            headers: requestHeaders,
            redirect: "manual",
            signal: AbortSignal.timeout(timeoutMs),
          },
          addresses,
        );
      } else {
        const wreqOptions: Record<string, unknown> = {
          browser,
          os,
          headers: requestHeaders,
          redirect: "manual" as const,
          timeout: timeoutMs,
        };
        const hostname = new URL(currentUrl).hostname;
        if (!hostname.startsWith("[")) {
          wreqOptions.resolve = { [hostname]: addresses };
        }
        if (proxy) wreqOptions.proxy = proxy;
        response = (await wreqFetch!(
          currentUrl,
          wreqOptions as Parameters<NonNullable<typeof wreqFetch>>[1],
        )) as unknown as Response;
      }
      const location = response.headers.get("location");
      if (!isRedirectStatus(response.status) || !location) break;
      await response.body?.cancel().catch(() => {
        console.error("Failed to cancel redirect response body");
      });
      if (hops >= maxRedirects) {
        return {
          error: `Redirect limit (${maxRedirects}) exceeded for ${url}.`,
          code: "too_many_redirects",
          phase: "loading",
          retryable: false,
          url: opts.url,
          finalUrl: undefined,
          statusCode: undefined,
        };
      }
      hops += 1;
      currentUrl = new URL(location, currentUrl).href;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      error: `Network error fetching ${url}: ${message}`,
      code: "network_error",
      phase: "connecting",
      retryable: true,
      url,
      finalUrl: undefined,
      statusCode: undefined,
    };
  }

  const finalUrl = response.url || currentUrl;
  const contentType = response.headers.get("content-type") ?? "";
  const statusCode = response.status;

  if (!response.ok) {
    return {
      error: `Server returned HTTP ${statusCode} ${response.statusText} for ${url}.`,
      code: "http_error",
      phase: "loading",
      retryable: statusCode >= 500 || statusCode === 429,
      url,
      finalUrl,
      statusCode,
    };
  }

  const rawBody = await response.text();

  // Handle client-side redirects
  const clientRedirect = extractClientSideRedirect(rawBody, finalUrl);
  if (clientRedirect) {
    if (redirectCount >= maxRedirects) {
      return {
        error: `Redirect limit (${maxRedirects}) exceeded for ${url}.`,
        code: "too_many_redirects",
        phase: "loading",
        retryable: false,
        url,
        finalUrl,
        statusCode: undefined,
      };
    }
    return fetchWithRedirects({ ...opts, url: clientRedirect }, redirectCount + 1);
  }

  // Handle raw format
  if (format === "raw") {
    return rawFetchResult(url, finalUrl, statusCode, contentType, rawBody, maxChars, "raw");
  }

  // Handle JSON responses
  const jsonResponse = isJsonResponse(contentType, rawBody);
  if (jsonResponse) {
    try {
      const parsed = JSON.parse(rawBody);
      // Compact: the content is replayed in the transcript on every turn.
      const json = JSON.stringify(parsed);
      return {
        url,
        finalUrl,
        statusCode,
        mimeType: normalizeContentType(contentType),
        contentLength: rawBody.length,
        title: undefined,
        author: undefined,
        description: undefined,
        siteName: undefined,
        publishedDate: undefined,
        content: truncateContent(json, maxChars),
        format: format === "json" ? "json" : "markdown",
      };
    } catch {
      // Fall through to HTML extraction
    }
  }

  // Extract content using defuddle
  if (
    isTextualContentType(contentType) ||
    contentType === "" ||
    format === "markdown" ||
    format === "text" ||
    format === "html"
  ) {
    try {
      const extracted = await Defuddle(rawBody, finalUrl, {
        markdown: format === "markdown",
        removeImages,
        includeReplies,
        useAsync: false,
      });

      // Defense in depth: a 200 response can still be a bot-block
      // interstitial (e.g. Reddit's "Welcome to Reddit" shell). Never
      // return that as successful content.
      if (extracted.title && BOT_BLOCK_TITLES.has(extracted.title)) {
        return {
          error: `Server returned a bot-block interstitial for ${url} (title: "${extracted.title}"). The site is blocking this server. try a different source.`,
          code: "bot_block_page",
          phase: "loading",
          retryable: false,
          url,
          finalUrl,
          statusCode,
        };
      }

      const content =
        format === "markdown"
          ? (extracted.contentMarkdown ?? extracted.content ?? "")
          : (extracted.content ?? "");

      return {
        url,
        finalUrl,
        statusCode,
        mimeType: normalizeContentType(contentType),
        contentLength: rawBody.length,
        title: extracted.title || undefined,
        author: extracted.author || undefined,
        description: extracted.description || undefined,
        siteName: extracted.site || undefined,
        publishedDate: extracted.published || undefined,
        content: truncateContent(content, maxChars),
        format,
      };
    } catch {
      // Fallback: return raw body as text
      return rawFetchResult(url, finalUrl, statusCode, contentType, rawBody, maxChars, "text");
    }
  }

  // Fallback for unknown content types
  return rawFetchResult(url, finalUrl, statusCode, contentType, rawBody, maxChars, "text");
}
