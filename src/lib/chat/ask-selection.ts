/**
 * A selection marked in a file viewer, handed to the composer of the chat
 * beside it. The registry lets a file tab reach the composer across the
 * layout's sibling branches.
 */

import { useSyncExternalStore } from "react";
import { addListener } from "../listener-set";
import { buildQuoteBlock } from "./quote-insert";

export interface AskedSelection {
  /** What the user marked. */
  text: string;
  /** The file it came from, as the workspace knows it. */
  path: string;
  /** 1-based first and last line, when the viewer knows them. */
  startLine?: number;
  endLine?: number;
  /** Which side of a diff the selection came from. */
  side?: "original" | "modified";
}

type AskListener = (selection: AskedSelection) => void;

const listeners = new Set<AskListener>();
const availabilityListeners = new Set<() => void>();

function notifyAvailability() {
  for (const notify of availabilityListeners) notify();
}

/** Listen for a selection a viewer wants the chat to answer. */
export function subscribeAskSelection(listener: AskListener): () => void {
  const unsubscribe = addListener(listeners, listener);
  notifyAvailability();
  return () => {
    unsubscribe();
    notifyAvailability();
  };
}

/** Hand a selection to the mounted composer. False when no chat is open. */
export function askSelection(selection: AskedSelection): boolean {
  if (listeners.size === 0) return false;
  for (const listener of [...listeners]) listener(selection);
  return true;
}

function subscribeAvailability(onChange: () => void): () => void {
  return addListener(availabilityListeners, onChange);
}

/** Whether a composer is mounted to receive the selection. */
export function useAskAvailable(): boolean {
  return useSyncExternalStore(
    subscribeAvailability,
    () => listeners.size > 0,
    () => false,
  );
}

/** The source line a selection is quoted under, in backticks for markdown. */
function sourceLine({ path, startLine, endLine, side }: AskedSelection): string {
  if (startLine === undefined) {
    return side ? `\`${path} (${side})\`` : `\`${path}\``;
  }
  const range =
    endLine !== undefined && endLine !== startLine ? `${startLine}-${endLine}` : `${startLine}`;
  return side ? `\`${path}:${range} (${side})\`` : `\`${path}:${range}\``;
}

/** The composer block for a selection: where it came from, then the quote. */
export function buildAskBlock(selection: AskedSelection): string {
  const quote = buildQuoteBlock(selection.text);
  if (!quote) return "";
  return `In ${sourceLine(selection)}:\n${quote}`;
}
