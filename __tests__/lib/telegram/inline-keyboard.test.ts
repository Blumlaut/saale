import { describe, it, expect } from "vitest";
import { KEYBOARD_OPTIONS_PER_PAGE, keyboardPage } from "@/lib/telegram/inline-keyboard";

describe("keyboardPage", () => {
  it("splits the options into pages", () => {
    expect(keyboardPage(13, 0)).toEqual({ page: 0, totalPages: 3, start: 0 });
    expect(keyboardPage(13, 1)).toEqual({
      page: 1,
      totalPages: 3,
      start: KEYBOARD_OPTIONS_PER_PAGE,
    });
  });

  it("keeps an empty keyboard on a single page", () => {
    expect(keyboardPage(0, 0)).toEqual({ page: 0, totalPages: 1, start: 0 });
  });

  it("clamps a page before the first and past the last", () => {
    expect(keyboardPage(13, -1)).toEqual({ page: 0, totalPages: 3, start: 0 });
    expect(keyboardPage(13, 99)).toEqual({ page: 2, totalPages: 3, start: 12 });
  });
});
