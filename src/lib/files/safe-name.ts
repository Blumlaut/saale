import path from "path";

/**
 * Sanitize a user-supplied file name so it cannot escape the destination
 * directory. Falls back to "file" for names that sanitize to empty
 * (e.g. "....").
 */
export function sanitizeFileName(name: string): string {
  const base = path
    .basename(name)
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/^\.+/, "");
  return base || "file";
}
