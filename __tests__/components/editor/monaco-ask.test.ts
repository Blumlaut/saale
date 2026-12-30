import { describe, expect, it } from "vitest";
import { askStateFromEditor, isAskableSelection } from "@/components/editor/monaco-ask";
import type * as monaco from "monaco-editor";

function fakeEditor(selection: unknown, visible: Record<string, unknown>) {
  return {
    getSelection: () => selection,
    getScrolledVisiblePosition: (pos: { lineNumber: number }) => visible[String(pos.lineNumber)],
    getLayoutInfo: () => ({ height: 400 }),
  } as unknown as monaco.editor.ICodeEditor;
}

function fakeModel(text: string) {
  return {
    getValueInRange: () => text,
  } as unknown as monaco.editor.ITextModel;
}

function selection(startLine: number, startColumn: number, endLine: number, endColumn: number) {
  return {
    isEmpty: () => false,
    startLineNumber: startLine,
    getStartPosition: () => ({ lineNumber: startLine, column: startColumn }),
    getEndPosition: () => ({ lineNumber: endLine, column: endColumn }),
  };
}

describe("isAskableSelection", () => {
  it("accepts a non-blank selection and rejects an empty or blank one", () => {
    const editor = fakeEditor(selection(1, 1, 1, 4), { "1": { top: 0, left: 0, height: 16 } });
    expect(isAskableSelection(editor, fakeModel("new"))).toBe(true);
    expect(isAskableSelection(editor, fakeModel("   "))).toBe(false);
    const empty = {
      isEmpty: () => true,
      startLineNumber: 1,
      getStartPosition: () => ({ lineNumber: 1, column: 1 }),
      getEndPosition: () => ({ lineNumber: 1, column: 1 }),
    };
    expect(isAskableSelection(fakeEditor(empty, {}), fakeModel("new"))).toBe(false);
  });
});

describe("askStateFromEditor", () => {
  it("reports the trimmed text, lines and anchor for a selection", () => {
    const editor = fakeEditor(selection(3, 1, 4, 6), {
      "3": { top: 20, left: 10, height: 16 },
      "4": { top: 36, left: 40, height: 16 },
    });
    expect(askStateFromEditor(editor, fakeModel("  alpha\nbeta  "))).toEqual({
      text: "alpha\nbeta",
      startLine: 3,
      endLine: 4,
      anchor: { top: 20, bottom: 52, centerX: 10, viewportHeight: 400 },
    });
  });

  it("ends a selection at column 1 on the previous line", () => {
    const editor = fakeEditor(selection(2, 1, 3, 1), {
      "2": { top: 16, left: 0, height: 16 },
      "3": { top: 32, left: 0, height: 16 },
    });
    expect(askStateFromEditor(editor, fakeModel("only line"))?.endLine).toBe(2);
  });

  it("returns nothing for an empty or blank selection", () => {
    const empty = {
      isEmpty: () => true,
      startLineNumber: 1,
      getStartPosition: () => ({ lineNumber: 1, column: 1 }),
      getEndPosition: () => ({ lineNumber: 1, column: 1 }),
    };
    expect(askStateFromEditor(fakeEditor(empty, {}), fakeModel(""))).toBeNull();
    expect(
      askStateFromEditor(
        fakeEditor(selection(1, 1, 1, 4), { "1": { top: 0, left: 0, height: 16 } }),
        fakeModel("   "),
      ),
    ).toBeNull();
  });
});
