/**
 * A view that takes the whole window on a phone and brings its own header. The
 * shell's bar steps aside for it so the view (and its composer) owns the screen.
 */
export function hasOwnHeader(pathname: string): boolean {
  const [, area, ...rest] = pathname.split("/").filter(Boolean);
  // /dashboard/chat/<sessionId>
  if (area === "chat") return rest.length >= 1;
  // /dashboard/coder/<projectId>/<chatId>
  if (area === "coder") return rest.length >= 2;
  return false;
}
