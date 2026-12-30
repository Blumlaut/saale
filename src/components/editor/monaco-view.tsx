"use client";

/** A Monaco text view over content the caller fetched. */

import type { ColorMode } from "@/lib/theme";
import { MonacoHost } from "./monaco-host";
import type { MonacoSelection } from "./monaco-ask";

export type { MonacoSelection } from "./monaco-ask";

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
  return (
    <MonacoHost
      spec={{ kind: "single", content, readOnly, onContentChange, onSave }}
      language={language}
      mode={mode}
      fontSize={fontSize}
      label="Opening…"
      onAskSelection={onAskSelection}
    />
  );
}
