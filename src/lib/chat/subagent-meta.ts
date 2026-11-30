import { extractToolMeta } from "./tool-meta";

/**
 * What a `subagent` call tells the transcript.
 *
 * Client-safe: the card reads this and the tool writes it, so it lives outside
 * the module that reads the chats from the database.
 */

/** The shape of the `_saaleSubagentMeta` block. */
export interface SubagentCardMeta {
  type: "subagent";
  /** The role's id, as the tool takes it. */
  role: string;
  /** The role's name, for the card's title. */
  roleLabel: string;
  /** The child chat the call started. */
  sessionId: string;
  /** The name that chat's agent goes by. Absent from a card written before it had one. */
  name?: string;
  /** The child's title, which is the task. */
  title: string;
  /** Where that chat's page is, so the card can open it. */
  href: string;
  /** The child's report, bounded. The transcript holds the whole of it. */
  reply: string;
  /** The call returned at once; the report arrives in this chat later. */
  background?: boolean;
}

/** The page a subagent's chat lives at. */
export function subagentChatHref(projectId: string | null, sessionId: string): string {
  return projectId ? `/dashboard/coder/${projectId}/${sessionId}` : `/dashboard/chat/${sessionId}`;
}

/** A transcript row, as far as this scan needs it. */
type TranscriptRow = { toolCalls?: ReadonlyArray<{ result?: string | undefined }> | undefined };

/**
 * The children a transcript started that `seen` does not hold yet.
 *
 * A live turn keeps re-rendering its rows, so the caller remembers what it has
 * already announced and this only returns what is new.
 */
export function unseenSubagentIds(
  messages: ReadonlyArray<TranscriptRow>,
  seen: ReadonlySet<string>,
): string[] {
  // A live turn re-reads this on every token, so the results that cannot hold a
  // block are skipped by a substring check before the parser walks them.
  const metas = messages.flatMap((message) =>
    (message.toolCalls ?? [])
      .filter((call) => call.result?.includes('"_saaleSubagentMeta"'))
      .map((call) => extractToolMeta<SubagentCardMeta>(call.result)),
  );

  const started = new Set<string>();
  for (const meta of metas) {
    if (meta?.type !== "subagent" || seen.has(meta.sessionId)) continue;
    started.add(meta.sessionId);
  }
  return [...started];
}
