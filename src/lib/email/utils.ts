import { format } from "date-fns";
import { splitCommaList } from "@/lib/utils";

/**
 * Strip null bytes and other invalid UTF-8 codepoints that PostgreSQL rejects.
 * Returns `null` for nullish/false inputs.
 */
export function sanitizePostgresString(str: unknown): string | null {
  if (str == null || str === false) return null;
  return String(str).replace(/\0/g, "");
}

/** A parsed recipient list as the one comma-separated string a row holds. */
export function addressListToString(
  addresses: Array<{ address?: string | null | undefined }> | undefined,
): string {
  return (addresses ?? [])
    .map((entry) => entry.address ?? "")
    .filter(Boolean)
    .join(", ");
}

/**
 * Parse a `to` field value that may be stored as a JSON string, array, or plain string.
 */
export function parseAddresses(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.filter(Boolean);
  if (typeof raw === "string" && raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.filter(Boolean);
      if (typeof parsed === "string") return [parsed];
    } catch {
      return [raw];
    }
  }
  return [];
}

/**
 * Split a comma-separated email address string into trimmed, non-empty parts.
 */
export function splitEmailAddresses(input: string): string[] {
  return splitCommaList(input);
}

/** A query-string date, or undefined when it is missing or unparseable. */
export function searchDate(value: string | null | undefined): Date | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/** The name to show for a message's sender, falling back to their address. */
export function senderLabel(message: {
  fromName: string | null;
  fromEmail: string | null;
}): string {
  return message.fromName || message.fromEmail || "Unknown Sender";
}

/** A message's date as "Mar 1, 2026 at 10:00 AM". */
export function formatMessageDate(date: string | Date): string {
  return format(new Date(date), "MMM d, yyyy 'at' h:mm a");
}
