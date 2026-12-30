/**
 * Turning a Monaco selection into the Ask pill state: the trimmed text, the
 * lines it spans, and where the pill sits over it. Shared by the plain view
 * and the diff view, which both track a selection in an editor.
 */

import type * as monaco from "monaco-editor";
import type { SelectionAnchor } from "@/components/shared/selection-chip";

/** The trimmed text of a Monaco selection and the lines it spans. */
export interface MonacoSelection {
  text: string;
  /** 1-based. */
  startLine: number;
  /** 1-based. */
  endLine: number;
}

export interface MonacoAskState extends MonacoSelection {
  anchor: SelectionAnchor;
}

/** Whether the editor holds a non-blank selection worth asking about. */
export function isAskableSelection(
  editor: monaco.editor.ICodeEditor,
  model: monaco.editor.ITextModel,
): boolean {
  const selection = editor.getSelection();
  return !!selection && !selection.isEmpty() && model.getValueInRange(selection).trim() !== "";
}

export function askStateFromEditor(
  editor: monaco.editor.ICodeEditor,
  model: monaco.editor.ITextModel,
): MonacoAskState | null {
  const selection = editor.getSelection();
  const text = selection && !selection.isEmpty() ? model.getValueInRange(selection).trim() : "";
  if (!selection || !text) return null;
  const start = editor.getScrolledVisiblePosition(selection.getStartPosition());
  const end = editor.getScrolledVisiblePosition(selection.getEndPosition());
  if (!start || !end) return null;
  const endPosition = selection.getEndPosition();
  // A selection ending at column 1 stops after the previous line's newline,
  // so the range ends on the line with selected text.
  const endLine =
    endPosition.column === 1 && endPosition.lineNumber > selection.startLineNumber
      ? endPosition.lineNumber - 1
      : endPosition.lineNumber;
  return {
    text,
    startLine: selection.startLineNumber,
    endLine,
    anchor: {
      top: start.top,
      bottom: end.top + end.height,
      centerX: selection.startLineNumber === endLine ? (start.left + end.left) / 2 : start.left,
      viewportHeight: editor.getLayoutInfo().height,
    },
  };
}
