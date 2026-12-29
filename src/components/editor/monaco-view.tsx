"use client";

/**
 * A Monaco text view over content the caller fetched. The host boots
 * asynchronously, so an overlay covers the container until Monaco paints.
 *
 * The component is keyed per file by its parent; content and language updates
 * for the same file sync the model in place, keeping cursor and scroll.
 */

import { useEffect, useRef, useState } from "react";
import type * as monaco from "monaco-editor";
import { initMonaco } from "@/lib/editor/monaco";
import type { ColorMode } from "@/lib/theme";
import {
  ASK_SELECTION_CHIP,
  SelectionChip,
  type SelectionAnchor,
} from "@/components/shared/selection-chip";
import { MONACO_FONT, MonacoSurface, useMonacoTheme } from "./monaco-surface";

/** The trimmed text of a Monaco selection and the lines it spans. */
export interface MonacoSelection {
  text: string;
  /** 1-based. */
  startLine: number;
  /** 1-based. */
  endLine: number;
}

interface AskState extends MonacoSelection {
  anchor: SelectionAnchor;
}

export interface MonacoViewProps {
  content: string;
  /** Monaco language id; "" renders as plaintext. */
  language: string;
  mode: ColorMode;
  fontSize?: number;
  readOnly?: boolean;
  onContentChange?: (content: string) => void;
  /** Bound to Cmd/Ctrl+S inside the editor. */
  onSave?: () => void;
  /** When set, a selection offers an Ask pill above it. */
  onAskSelection?: (selection: MonacoSelection) => void;
}

export function MonacoView({
  content,
  language,
  mode,
  fontSize = 12,
  readOnly = true,
  onContentChange,
  onSave,
  onAskSelection,
}: MonacoViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const modelRef = useRef<monaco.editor.ITextModel | null>(null);
  const [ready, setReady] = useState(false);
  const [ask, setAsk] = useState<AskState | null>(null);
  const [lastAskAnchor, setLastAskAnchor] = useState<SelectionAnchor | null>(null);

  // Latest props — the mount effect closes over the first render's values, so
  // the model starts from whatever the caller has by the time the host boots.
  const contentRef = useRef(content);
  const languageRef = useRef(language);
  const onContentChangeRef = useRef(onContentChange);
  const onSaveRef = useRef(onSave);
  const onAskSelectionRef = useRef(onAskSelection);

  useEffect(() => {
    contentRef.current = content;
    languageRef.current = language;
    onContentChangeRef.current = onContentChange;
    onSaveRef.current = onSave;
    onAskSelectionRef.current = onAskSelection;
  }, [content, language, onContentChange, onSave, onAskSelection]);

  useEffect(() => {
    let disposed = false;
    let editor: monaco.editor.IStandaloneCodeEditor | null = null;
    let model: monaco.editor.ITextModel | null = null;

    void (async () => {
      try {
        const m = await initMonaco();
        if (disposed || !containerRef.current) return;

        model = m.editor.createModel(contentRef.current, languageRef.current || "plaintext");
        if (disposed) {
          model.dispose();
          return;
        }
        modelRef.current = model;

        editor = m.editor.create(containerRef.current, {
          model,
          automaticLayout: true,
          fontFamily: MONACO_FONT,
          fontSize,
          readOnly,
          tabSize: 2,
          minimap: { enabled: false },
          scrollBeyondLastLine: false,
          wordWrap: "off",
          renderLineHighlight: "line",
          padding: { top: 8 },
          scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
        });
        if (!readOnly) {
          editor.onDidChangeModelContent(() => {
            if (model && !model.isDisposed()) onContentChangeRef.current?.(model.getValue());
          });
          // The browser's own Ctrl+S would otherwise offer to save the page.
          editor.addCommand(m.KeyMod.CtrlCmd | m.KeyCode.KeyS, () => onSaveRef.current?.());
        }
        // The pill follows the selection while the editor has focus.
        const liveEditor = editor;
        const liveModel = model;
        const syncAsk = () => {
          if (disposed || liveModel.isDisposed()) return;
          const selection = liveEditor.getSelection();
          const asked =
            selection && !selection.isEmpty() ? liveModel.getValueInRange(selection).trim() : "";
          if (!selection || !asked) {
            setAsk(null);
            return;
          }
          const start = liveEditor.getScrolledVisiblePosition(selection.getStartPosition());
          const end = liveEditor.getScrolledVisiblePosition(selection.getEndPosition());
          if (!start || !end) {
            setAsk(null);
            return;
          }
          const endPosition = selection.getEndPosition();
          // A selection ending at column 1 stops after the previous line's
          // newline, so the range ends on the line with selected text.
          const endLine =
            endPosition.column === 1 && endPosition.lineNumber > selection.startLineNumber
              ? endPosition.lineNumber - 1
              : endPosition.lineNumber;
          const anchor: SelectionAnchor = {
            top: start.top,
            bottom: end.top + end.height,
            centerX:
              selection.startLineNumber === endLine ? (start.left + end.left) / 2 : start.left,
            viewportHeight: liveEditor.getLayoutInfo().height,
          };
          setLastAskAnchor(anchor);
          setAsk({
            text: asked,
            startLine: selection.startLineNumber,
            endLine,
            anchor,
          });
        };
        liveEditor.onDidChangeCursorSelection(syncAsk);
        liveEditor.onDidScrollChange(() => setAsk(null));
        liveEditor.onDidBlurEditorWidget(() => setAsk(null));
        liveEditor.onDidFocusEditorWidget(syncAsk);

        editorRef.current = editor;
        setReady(true);
      } catch (err) {
        console.error("[monaco] failed to mount editor:", err);
        setReady(true);
      }
    })();

    return () => {
      disposed = true;
      editorRef.current = null;
      modelRef.current = null;
      editor?.dispose();
      model?.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    editorRef.current?.updateOptions({ readOnly });
  }, [readOnly]);

  // A file the caller re-read: sync the model in place so the view refreshes
  // without losing cursor and scroll. No-op on mount.
  useEffect(() => {
    const model = modelRef.current;
    const editor = editorRef.current;
    if (!model || model.isDisposed() || model.getValue() === content) return;
    const scrollTop = editor?.getScrollTop() ?? 0;
    model.setValue(content);
    editor?.setScrollTop(scrollTop);
  }, [content]);

  useEffect(() => {
    const model = modelRef.current;
    if (!model || model.isDisposed() || model.getLanguageId() === (language || "plaintext")) return;
    const m = initMonaco().then((ns) => ns.editor.setModelLanguage(model, language || "plaintext"));
    void m;
  }, [language]);

  useMonacoTheme(mode);

  const askNow = () => {
    if (!ask) return;
    onAskSelectionRef.current?.({ text: ask.text, startLine: ask.startLine, endLine: ask.endLine });
    setAsk(null);
  };

  return (
    <div className="relative h-full w-full">
      <MonacoSurface containerRef={containerRef} ready={ready} label="Opening…" />
      {onAskSelection ? (
        <SelectionChip
          anchor={ask?.anchor ?? lastAskAnchor}
          visible={ask !== null}
          chip={ASK_SELECTION_CHIP}
          onClick={askNow}
        />
      ) : null}
    </div>
  );
}
