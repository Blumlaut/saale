/** Paging of the inline keyboards Telegram renders, one button per row. */

/** Options per keyboard page. 1 button per row, readable on a phone. */
export const KEYBOARD_OPTIONS_PER_PAGE = 6;

/** The page an inline keyboard shows, clamped to the options it has. */
export function keyboardPage(
  optionCount: number,
  wantedPage: number,
): { page: number; totalPages: number; start: number } {
  const totalPages = Math.max(Math.ceil(optionCount / KEYBOARD_OPTIONS_PER_PAGE), 1);
  const page = Math.min(Math.max(wantedPage, 0), totalPages - 1);
  return { page, totalPages, start: page * KEYBOARD_OPTIONS_PER_PAGE };
}
