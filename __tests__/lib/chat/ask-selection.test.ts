import { describe, expect, it, vi } from "vitest";
import {
  askSelection,
  buildAskBlock,
  subscribeAskSelection,
  type AskedSelection,
} from "@/lib/chat/ask-selection";

describe("buildAskBlock", () => {
  it("puts the file and line range above a quoted multi-line selection", () => {
    expect(
      buildAskBlock({
        path: "src/app.ts",
        startLine: 12,
        endLine: 14,
        text: "const a = 1;\nconst b = 2;",
      }),
    ).toBe("In `src/app.ts:12-14`:\n> const a = 1;\n> const b = 2;");
  });

  it("names one line when the selection starts and ends on it", () => {
    expect(buildAskBlock({ path: "README.md", startLine: 3, endLine: 3, text: "hello" })).toBe(
      "In `README.md:3`:\n> hello",
    );
  });

  it("omits the lines a rendered preview cannot know", () => {
    expect(buildAskBlock({ path: "docs/guide.md", text: "some words" })).toBe(
      "In `docs/guide.md`:\n> some words",
    );
  });

  it("names the diff side when the selection came from one", () => {
    expect(
      buildAskBlock({
        path: "src/app.ts",
        startLine: 12,
        endLine: 14,
        side: "original",
        text: "const a = 1;",
      }),
    ).toBe("In `src/app.ts:12-14 (original)`:\n> const a = 1;");
  });

  it("returns nothing for an empty selection", () => {
    expect(buildAskBlock({ path: "a.ts", startLine: 1, endLine: 1, text: "  \n " })).toBe("");
  });
});

describe("askSelection", () => {
  it("hands a selection to every mounted composer", () => {
    const first = vi.fn();
    const second = vi.fn();
    const stopFirst = subscribeAskSelection(first);
    const stopSecond = subscribeAskSelection(second);
    try {
      const selection: AskedSelection = { path: "a.ts", text: "x", startLine: 1, endLine: 1 };
      expect(askSelection(selection)).toBe(true);
      expect(first).toHaveBeenCalledWith(selection);
      expect(second).toHaveBeenCalledWith(selection);
    } finally {
      stopFirst();
      stopSecond();
    }
  });

  it("reports nothing handled when no chat is open", () => {
    expect(askSelection({ path: "a.ts", text: "x" })).toBe(false);
  });

  it("stops delivering once the composer unsubscribes", () => {
    const listener = vi.fn();
    const stop = subscribeAskSelection(listener);
    stop();
    expect(askSelection({ path: "a.ts", text: "x" })).toBe(false);
    expect(listener).not.toHaveBeenCalled();
  });
});
