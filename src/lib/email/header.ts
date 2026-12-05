/**
 * Strip CR/LF characters so a value cannot add a header of its own.
 *
 * Every address, subject and display name that reaches an SMTP envelope goes
 * through here, in both the user's mail and the instance's.
 */
export function sanitizeHeader(value: string): string {
  return value.replace(/[\r\n]/g, "");
}

/** One `Name: value` line, with its folded continuations joined back onto it. */
const HEADER_LINE = /^([^:\s]+):\s*([\s\S]*)$/;

/** The ids a conversation is grouped by, as a message header carries them. */
export interface ThreadHeaders {
  messageId: string | null;
  references: string | null;
}

/** One header as the server wrote it. */
export interface RawHeader {
  name: string;
  value: string;
}

/**
 * Every header of a raw message or header block, in the order the server wrote
 * them.
 *
 * A repeated name keeps every occurrence: the Received chain says where a
 * message came from, and its first hop is the one that matters. The block ends
 * at the first blank line, so a whole message source answers just its headers.
 */
export function readHeaderList(raw: Buffer | string | undefined): RawHeader[] {
  const lines = String(raw ?? "").split(/\r?\n/);
  const unfolded: string[] = [];

  for (const line of lines) {
    if (line.trim() === "") break;
    const last = unfolded.length - 1;
    // A leading space or tab continues the header above it.
    if (last >= 0 && (line.startsWith(" ") || line.startsWith("\t"))) {
      unfolded[last] = `${unfolded[last]} ${line.trim()}`;
      continue;
    }
    unfolded.push(line);
  }

  const headers: RawHeader[] = [];
  for (const line of unfolded) {
    const match = line.match(HEADER_LINE);
    if (!match) continue;
    headers.push({ name: match[1] ?? "", value: (match[2] ?? "").trim() });
  }
  return headers;
}

/**
 * Read the thread ids out of a message's raw header block.
 *
 * The block is what an IMAP FETCH returns for the requested header names, so it
 * holds folded lines and whatever encoding the sender used; only the ids matter
 * here. A header that is absent answers null, which leaves the row's value be.
 */
export function parseThreadHeaders(raw: Buffer | undefined): ThreadHeaders {
  const headers = readHeaders(raw);
  const messageId = headers.get("message-id")?.match(/<[^<>]+>/)?.[0] ?? null;
  const references = headers.get("references")?.trim() || null;
  return { messageId, references };
}

/** Every header in the block, lowercased name → unfolded value. The first one wins. */
function readHeaders(raw: Buffer | undefined): Map<string, string> {
  const headers = new Map<string, string>();
  for (const { name, value } of readHeaderList(raw)) {
    const key = name.toLowerCase();
    if (!key || headers.has(key)) continue;
    headers.set(key, value.replace(/\s+/g, " ").trim());
  }
  return headers;
}
