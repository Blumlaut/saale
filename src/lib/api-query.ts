/**
 * Query-string plumbing shared by the list endpoints.
 */

const DEFAULT_PAGE_LIMIT = 100;
const MAX_PAGE_LIMIT = 200;

/** The page a list route reads from its query string. */
export function parsePageWindow(searchParams: URLSearchParams): { limit: number; offset: number } {
  const limit = Math.min(
    parseInt(searchParams.get("limit") ?? String(DEFAULT_PAGE_LIMIT)),
    MAX_PAGE_LIMIT,
  );
  const offset = parseInt(searchParams.get("offset") ?? "0");
  return { limit, offset };
}
