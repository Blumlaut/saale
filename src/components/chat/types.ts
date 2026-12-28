import type { TurnStats } from "@/lib/pi/turn-stats";
import type { ChatParticipant } from "@/lib/cowork/types";

export interface ToolCallData {
  id: string;
  name: string;
  args: Record<string, unknown>;
  /**
   * `pending` is the client-only state of a call whose arguments the model is
   * still writing. Pi announces the call (`toolcall_start`) well before it
   * starts executing, so a card that waits for `running` leaves the agent
   * looking idle while it fills in the arguments. Never persisted: every row
   * in the database was executed.
   */
  status: "pending" | "running" | "completed" | "error";
  result: string | undefined;
  error: string | undefined;
  /**
   * Safe one-line description set by the share endpoints in place of
   * `args`/`result`. Present only on redacted public-share payloads.
   */
  redacted?: string;
  /**
   * The picture this call produced, on a share payload: where to fetch it from,
   * and the size its frame takes. Never a workspace path.
   */
  image?: { src: string; width?: number; height?: number };
}

export interface AttachmentData {
  id: string;
  storageId: string;
  fileName: string;
  mimeType: string;
  size: number;
  width?: number;
  height?: number;
}

export interface ApprovalData {
  toolCallId: string;
  toolName: string;
  /**
   * The chat the call belongs to, which is the one that resolves it. A
   * subagent's card shows in the chat that started it, and is answered there.
   */
  sessionId?: string;
  args: Record<string, unknown>;
  /**
   * One-line "what is this call about", resolved server-side (ID-only
   * references look up the user's own records). Absent on pre-existing
   * requests. the card re-derives one from the arguments.
   */
  summary?: string | null;
  /**
   * The calls one decision stands in for, when it covers more than this call
   * a codemode script's approval covers the calls it announced. Mirrors
   * `ApprovalBatch` in `@/lib/pi/tool-approval-gate`.
   */
  batch?: ApprovalBatchData;
  expiresAt: string;
  resolved?: boolean;
  approved?: boolean;
}

/**
 * A dialog a plugin opened in the chat (Pi's `ctx.ui`). Mirrors
 * `PluginUiPayload` in `@/lib/plugin-ui/requests`.
 */
export interface PluginDialogData {
  id: string;
  kind: "select" | "confirm" | "input" | "editor";
  title: string;
  message: string | null;
  options: string[] | null;
  placeholder: string | null;
  prefill: string | null;
  expiresAt: string;
}

/** A plugin's status line, keyed so several can stand side by side. */
export interface PluginStatusData {
  key: string;
  text: string | null;
}

/** A panel a plugin put above or below the composer. */
export interface PluginWidgetData {
  key: string;
  lines: string[] | null;
  placement: "aboveEditor" | "belowEditor";
}

/** The tool calls a single approval covers. */
export interface ApprovalBatchData {
  /** Tool names the approval covers; a call to any other tool still asks. */
  tools: string[];
  /** The tool can reach names its source does not show. */
  dynamic?: boolean;
}

export interface CompactionData {
  tokensBefore: number;
}

/**
 * Token usage for a generation, as published by the session event tracker.
 *
 * `input`/`output`/`cacheRead`/`cacheWrite`/`total` are billed totals,
 * cumulative over the run. they exclude prompt-cache reads from `input`, so
 * they must never be used to gauge how full the context is. `contextTokens`
 * carries that instead (Pi's own context accounting).
 */
export interface TokenUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
  /** Tokens Pi expects on the next request, or null when unknown. */
  contextTokens: number | null;
  contextWindow: number;
}

export interface Message {
  id: string;
  role: "user" | "assistant" | "system" | "approval" | "compaction";
  content: string;
  thinking: string | undefined;
  /** Provider error when the turn failed (stopReason "error"). */
  errorMessage?: string | undefined;
  toolCalls: ToolCallData[] | undefined;
  parentMessageId: string | undefined;
  createdAt: string;
  /** Who sent a user turn, when a shared chat attributes it. */
  sender?: ChatParticipant | null | undefined;
  /** What the turn cost and how it filled the context (assistant turns only). */
  stats?: TurnStats | undefined;
  /**
   * The server turn that produced this message (client-side only). Live turns
   * are also identified by their `streaming-{turnId}` id, but `message_saved`
   * renames them to their DB row. this tag survives that, so a replayed event
   * for a turn already on screen updates it instead of adding a second copy.
   */
  turnId?: string | undefined;
  /**
   * When this client learned the row id of a turn it streamed (client clock).
   * A reload's snapshot that was read before the save committed cannot contain
   * the row, so the merge needs to tell "not committed yet" from "deleted"
   * only a save this recent explains the absence (see `mergeMessagesWithLive`).
   */
  savedAt?: number | undefined;
  attachments: AttachmentData[] | undefined;
  approval?: ApprovalData;
  compaction?: CompactionData;
}
