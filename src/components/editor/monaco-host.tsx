"use client";

/**
 * The one Monaco mount: it boots the editor or diff editor, keeps the
 * models in step with the props, and tracks selections for the Ask pill.
 * The plain view and the diff view are thin wrappers over it, so a feature
 * added here reaches both.
 *
 * The component is keyed per file by its parent; content updates for the
 * same file sync the models in place, keeping cursor and scroll.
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
import {
  askStateFromEditor,
  isAskableSelection,
  type MonacoAskState,
  type MonacoSelection,
} from "./monaco-ask";

export type MonacoSide = "original" | "modified";

/** A selection handed to `onAskSelection`; diff selections name their side. */
export type MonacoAskPayload = MonacoSelection & { side?: MonacoSide };

type SingleSpec = {
  kind: "single";
  content: string;
  readOnly?: boolean | undefined;
  onContentChange?: ((content: string) => void) | undefined;
  /** Bound to Cmd/Ctrl+S inside the editor. */
  onSave?: (() => void) | undefined;
};

type DiffSpec = {
  kind: "diff";
  /** File path, used for the model ids. */
  path: string;
  original: string;
  modified: string;
};

export type MonacoHostSpec = SingleSpec | DiffSpec;

export interface MonacoHostProps {
  spec: MonacoHostSpec;
  /** Monaco language id; "" renders as plaintext. */
  language: string;
  mode: ColorMode;
  fontSize?: number | undefined;
  label: string;
  /** When set, a selection offers an Ask pill above it. */
  onAskSelection?: ((selection: MonacoAskPayload) => void) | undefined;
}

interface TrackedEditor {
  /** Key into the spec's values: "main" for a single editor. */
  key: string;
  editor: monaco.editor.ICodeEditor;
  model: monaco.editor.ITextModel;
  side?: MonacoSide;
}

type AskState = MonacoAskState & { key: string; side?: MonacoSide };

export function MonacoHost({
  spec,
  language,
  mode,
  fontSize = 12,
  label,
  onAskSelection,
}: MonacoHostProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const entriesRef = useRef<TrackedEditor[]>([]);
  const userInteractedRef = useRef(false);
  const [ready, setReady] = useState(false);
  const [ask, setAsk] = useState<AskState | null>(null);
  const [lastAskAnchor, setLastAskAnchor] = useState<SelectionAnchor | null>(null);

  // Latest props — the mount effect closes over the first render's values, so
  // the models start from whatever the caller has by the time the host boots.
  const specRef = useRef(spec);
  const languageRef = useRef(language);
  const onAskSelectionRef = useRef(onAskSelection);
  useEffect(() => {
    specRef.current = spec;
    languageRef.current = language;
    onAskSelectionRef.current = onAskSelection;
  }, [spec, language, onAskSelection]);

  const readOnly = spec.kind === "single" ? (spec.readOnly ?? true) : true;
  const singleContent = spec.kind === "single" ? spec.content : undefined;
  const original = spec.kind === "diff" ? spec.original : undefined;
  const modified = spec.kind === "diff" ? spec.modified : undefined;
  // A diff remounts when its file or language changes, so the two sides
  // never share a model id; a single view syncs in place instead.
  const mountKey = spec.kind === "diff" ? `${spec.path}\0${language}` : "single";

  useEffect(() => {
    let disposed = false;
    let diff: monaco.editor.IStandaloneDiffEditor | null = null;
    let editor: monaco.editor.IStandaloneCodeEditor | null = null;
    const models: monaco.editor.ITextModel[] = [];

    void (async () => {
      try {
        const m = await initMonaco();
        if (disposed || !containerRef.current) return;

        const lang = languageRef.current || "plaintext";
        const current = specRef.current;
        const options: monaco.editor.IStandaloneEditorConstructionOptions = {
          automaticLayout: true,
          fontFamily: MONACO_FONT,
          fontSize,
          tabSize: 2,
          minimap: { enabled: false },
          scrollBeyondLastLine: false,
          wordWrap: "off",
          renderLineHighlight: "line",
          padding: { top: 8 },
          scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
        };

        let entries: TrackedEditor[];
        if (current.kind === "single") {
          const model = m.editor.createModel(current.content, lang);
          if (disposed) {
            model.dispose();
            return;
          }
          models.push(model);
          editor = m.editor.create(containerRef.current, {
            ...options,
            model,
            readOnly: current.readOnly ?? true,
          });
          if (!(current.readOnly ?? true)) {
            editor.onDidChangeModelContent(() => {
              if (!model.isDisposed()) {
                const live = specRef.current;
                if (live.kind === "single") live.onContentChange?.(model.getValue());
              }
            });
            // The browser's own Ctrl+S would otherwise offer to save the page.
            editor.addCommand(m.KeyMod.CtrlCmd | m.KeyCode.KeyS, () => {
              const live = specRef.current;
              if (live.kind === "single") live.onSave?.();
            });
          }
          entries = [{ key: "main", editor, model }];
        } else {
          const originalModel = m.editor.createModel(
            current.original,
            lang,
            m.Uri.parse(`git-diff://original${current.path}`),
          );
          const modifiedModel = m.editor.createModel(
            current.modified,
            lang,
            m.Uri.parse(`git-diff://modified${current.path}`),
          );
          if (disposed) {
            originalModel.dispose();
            modifiedModel.dispose();
            return;
          }
          models.push(originalModel, modifiedModel);
          diff = m.editor.createDiffEditor(containerRef.current, {
            ...options,
            readOnly: true,
            renderSideBySide: false,
          });
          diff.setModel({ original: originalModel, modified: modifiedModel });
          entries = [
            {
              key: "original",
              editor: diff.getOriginalEditor(),
              model: originalModel,
              side: "original",
            },
            {
              key: "modified",
              editor: diff.getModifiedEditor(),
              model: modifiedModel,
              side: "modified",
            },
          ];
        }
        entriesRef.current = entries;

        // The pill follows the selection while an editor has focus. Each
        // side owns its own ask state, so one side clearing its selection
        // never hides a pill the other side raised.
        for (const entry of entries) {
          const syncAsk = () => {
            if (disposed || entry.model.isDisposed()) return;
            const state = askStateFromEditor(entry.editor, entry.model);
            if (!state) {
              // A live selection whose anchor is not computable yet (a
              // layout pass mid-scroll) keeps its pill; only a cleared
              // selection hides it.
              if (isAskableSelection(entry.editor, entry.model)) return;
              setAsk((prev) => (prev?.key === entry.key ? null : prev));
              return;
            }
            setLastAskAnchor(state.anchor);
            setAsk({ ...state, key: entry.key, ...(entry.side ? { side: entry.side } : {}) });
          };
          entry.editor.onDidChangeCursorSelection(() => {
            userInteractedRef.current = true;
            syncAsk();
          });
          // A scroll moves the anchor, so re-derive it instead of hiding.
          entry.editor.onDidScrollChange(syncAsk);
          entry.editor.onDidBlurEditorWidget(() =>
            setAsk((prev) => (prev?.key === entry.key ? null : prev)),
          );
          entry.editor.onDidFocusEditorWidget(syncAsk);
        }
        setReady(true);

        // A file that changed at line 900 should not open at line 1. The call
        // waits for the diff, and the frame lets the editor lay out first.
        // Skip it once the user has moved: it resets the cursor, which
        // would undo a selection made while the host was still booting.
        if (diff) {
          requestAnimationFrame(() => {
            const selected = entries.some((entry) => !entry.editor.getSelection()?.isEmpty());
            if (!disposed && !userInteractedRef.current && !selected) void diff?.revealFirstDiff();
          });
        }
      } catch (err) {
        console.error("[monaco] failed to mount:", err);
        setReady(true);
      }
    })();

    return () => {
      disposed = true;
      entriesRef.current = [];
      editor?.dispose();
      diff?.dispose();
      for (const model of models) model.dispose();
    };
    // The models are keyed to this component instance, and the parent keys
    // the component per file, so they are built once and synced in place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mountKey]);

  useEffect(() => {
    if (specRef.current.kind !== "single") return;
    entriesRef.current[0]?.editor.updateOptions({ readOnly });
  }, [readOnly]);

  // A file the caller re-read: sync the models in place so the view refreshes
  // without losing cursor or scroll. No-op on mount.
  useEffect(() => {
    const values: Record<string, string | undefined> = {
      main: singleContent,
      original,
      modified,
    };
    for (const entry of entriesRef.current) {
      const next = values[entry.key];
      if (next === undefined || entry.model.isDisposed() || entry.model.getValue() === next)
        continue;
      const scrollTop = entry.editor.getScrollTop();
      entry.model.setValue(next);
      entry.editor.setScrollTop(scrollTop);
    }
  }, [singleContent, original, modified]);

  useEffect(() => {
    void initMonaco().then((ns) => {
      for (const entry of entriesRef.current) {
        if (
          !entry.model.isDisposed() &&
          entry.model.getLanguageId() !== (language || "plaintext")
        ) {
          ns.editor.setModelLanguage(entry.model, language || "plaintext");
        }
      }
    });
  }, [language]);

  useMonacoTheme(mode);

  const askNow = () => {
    if (!ask) return;
    onAskSelectionRef.current?.({
      text: ask.text,
      startLine: ask.startLine,
      endLine: ask.endLine,
      ...(ask.side ? { side: ask.side } : {}),
    });
    setAsk(null);
  };

  return (
    <div className="relative h-full w-full">
      <MonacoSurface containerRef={containerRef} ready={ready} label={label} />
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
