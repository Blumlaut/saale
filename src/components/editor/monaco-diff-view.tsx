"use client";

/**
 * A Monaco diff view over two contents the caller fetched (a commit's parent
 * and the commit itself). Models are transient, on a private scheme, so they
 * never collide with the editor's file models.
 *
 * The diff renders inline: the coder panel is one column wide, so a split
 * view would leave each side too narrow to read.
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
import { askStateFromEditor, type MonacoAskState, type MonacoSelection } from "./monaco-ask";

/** A selection in one side of a diff, with the side it came from. */
export interface MonacoDiffSelection extends MonacoSelection {
  side: "original" | "modified";
}

export interface MonacoDiffViewProps {
  /** File path, used for language detection and the model ids. */
  path: string;
  original: string;
  modified: string;
  /** Monaco language id; "" renders as plaintext. */
  language: string;
  mode: ColorMode;
  fontSize?: number;
  /** When set, a selection on either side offers an Ask pill above it. */
  onAskSelection?: (selection: MonacoDiffSelection) => void;
}

export function MonacoDiffView({
  path,
  original,
  modified,
  language,
  mode,
  fontSize = 12,
  onAskSelection,
}: MonacoDiffViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const diffRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  const originalModelRef = useRef<monaco.editor.ITextModel | null>(null);
  const modifiedModelRef = useRef<monaco.editor.ITextModel | null>(null);
  const [ready, setReady] = useState(false);
  const [ask, setAsk] = useState<MonacoAskState | null>(null);
  const [lastAskAnchor, setLastAskAnchor] = useState<SelectionAnchor | null>(null);
  const onAskSelectionRef = useRef(onAskSelection);
  const askSideRef = useRef<MonacoDiffSelection["side"]>("modified");

  // Latest props — the mount effect closes over the first render's values, so
  // the models start from whatever the caller has by the time the host boots.
  const originalRef = useRef(original);
  const modifiedRef = useRef(modified);

  useEffect(() => {
    originalRef.current = original;
    modifiedRef.current = modified;
    onAskSelectionRef.current = onAskSelection;
  }, [original, modified, onAskSelection]);

  useEffect(() => {
    let disposed = false;
    let diff: monaco.editor.IStandaloneDiffEditor | null = null;
    let originalModel: monaco.editor.ITextModel | null = null;
    let modifiedModel: monaco.editor.ITextModel | null = null;

    void (async () => {
      try {
        const m = await initMonaco();
        if (disposed || !containerRef.current) return;

        originalModel = m.editor.createModel(
          originalRef.current,
          language || "plaintext",
          m.Uri.parse(`git-diff://original${path}`),
        );
        modifiedModel = m.editor.createModel(
          modifiedRef.current,
          language || "plaintext",
          m.Uri.parse(`git-diff://modified${path}`),
        );
        if (disposed) {
          originalModel.dispose();
          modifiedModel.dispose();
          return;
        }
        originalModelRef.current = originalModel;
        modifiedModelRef.current = modifiedModel;

        diff = m.editor.createDiffEditor(containerRef.current, {
          readOnly: true,
          renderSideBySide: false,
          automaticLayout: true,
          fontFamily: MONACO_FONT,
          fontSize,
          minimap: { enabled: false },
          scrollBeyondLastLine: false,
          wordWrap: "off",
          renderLineHighlight: "line",
          padding: { top: 8 },
          scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
        });
        diff.setModel({ original: originalModel, modified: modifiedModel });
        diffRef.current = diff;

        // Each side is its own editor, so each tracks its own selection.
        // The pill reports the side, since the two line ranges differ.
        const sides = [
          { side: "original" as const, editor: diff.getOriginalEditor(), model: originalModel },
          { side: "modified" as const, editor: diff.getModifiedEditor(), model: modifiedModel },
        ];
        for (const { side, editor: sideEditor, model: sideModel } of sides) {
          const syncAsk = () => {
            if (disposed || sideModel.isDisposed()) return;
            const state = askStateFromEditor(sideEditor, sideModel);
            if (!state) {
              setAsk(null);
              return;
            }
            askSideRef.current = side;
            setLastAskAnchor(state.anchor);
            setAsk(state);
          };
          sideEditor.onDidChangeCursorSelection(syncAsk);
          sideEditor.onDidScrollChange(() => setAsk(null));
          sideEditor.onDidBlurEditorWidget(() => setAsk(null));
          sideEditor.onDidFocusEditorWidget(syncAsk);
        }
        setReady(true);

        // A file that changed at line 900 should not open at line 1. The call
        // waits for the diff, and the frame lets the editor lay out first.
        requestAnimationFrame(() => {
          if (!disposed) void diff?.revealFirstDiff();
        });
      } catch (err) {
        console.error("[monaco] failed to mount diff:", err);
        setReady(true);
      }
    })();

    return () => {
      disposed = true;
      diffRef.current = null;
      originalModelRef.current = null;
      modifiedModelRef.current = null;
      diff?.dispose();
      originalModel?.dispose();
      modifiedModel?.dispose();
    };
    // The models are keyed to this component instance, and the parent keys the
    // component per file, so they are built once and synced in place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, language]);

  // A re-read of the same commit: sync the models in place so the diff
  // recomputes without losing either side's scroll position. No-op on mount.
  useEffect(() => {
    const originalModel = originalModelRef.current;
    const modifiedModel = modifiedModelRef.current;
    const diff = diffRef.current;
    if (!originalModel || !modifiedModel || !diff) return;
    if (originalModel.getValue() !== original) {
      const editor = diff.getOriginalEditor();
      const scrollTop = editor.getScrollTop();
      originalModel.setValue(original);
      editor.setScrollTop(scrollTop);
    }
    if (modifiedModel.getValue() !== modified) {
      const editor = diff.getModifiedEditor();
      const scrollTop = editor.getScrollTop();
      modifiedModel.setValue(modified);
      editor.setScrollTop(scrollTop);
    }
  }, [original, modified]);

  useMonacoTheme(mode);

  const askNow = () => {
    if (!ask) return;
    // The pill sits over the side that produced it, so record which one.
    onAskSelectionRef.current?.({
      text: ask.text,
      startLine: ask.startLine,
      endLine: ask.endLine,
      side: askSideRef.current,
    });
    setAsk(null);
  };

  return (
    <div className="relative h-full w-full">
      <MonacoSurface containerRef={containerRef} ready={ready} label="Opening diff…" />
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
