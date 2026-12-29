"use client";

import { DomSelectionChip } from "@/components/shared/dom-selection-chip";
import { QUOTE_SELECTION_CHIP } from "@/components/shared/selection-chip";

interface SelectionQuoteButtonProps {
  /** Scrollable message-list container the button floats over. */
  containerRef: React.RefObject<HTMLDivElement | null>;
  onQuote: (text: string) => void;
  /** Changes when the message list re-renders its content (streaming,
      reloads) so the button can re-check a possibly stale selection. */
  version: number;
}

function elementOf(node: Node): Element | null {
  if (node.nodeType === Node.TEXT_NODE) return node.parentElement;
  return node instanceof Element ? node : null;
}

// Only selections fully inside quoteable bubbles count. otherwise the
// captured text would mix message content with timestamps, avatars, or
// the neighbouring bubble.
function acceptQuoted(range: Range): boolean {
  return (
    !!elementOf(range.startContainer)?.closest("[data-quoteable]") &&
    !!elementOf(range.endContainer)?.closest("[data-quoteable]")
  );
}

export function SelectionQuoteButton({
  containerRef,
  onQuote,
  version,
}: SelectionQuoteButtonProps) {
  return (
    <DomSelectionChip
      containerRef={containerRef}
      chip={QUOTE_SELECTION_CHIP}
      accepts={acceptQuoted}
      shortcut="q"
      version={version}
      onSelect={onQuote}
    />
  );
}
