"use client";

/**
 * A Monaco diff view over two contents the caller fetched (a commit's parent
 * and the commit itself).
 *
 * The diff renders inline: the coder panel is one column wide, so a split
 * view would leave each side too narrow to read.
 */

import type { ColorMode } from "@/lib/theme";
import { MonacoHost } from "./monaco-host";
import type { MonacoSelection } from "./monaco-ask";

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
  return (
    <MonacoHost
      spec={{ kind: "diff", path, original, modified }}
      language={language}
      mode={mode}
      fontSize={fontSize}
      label="Opening diff…"
      onAskSelection={
        onAskSelection
          ? (selection) => {
              if (selection.side) onAskSelection({ ...selection, side: selection.side });
            }
          : undefined
      }
    />
  );
}
