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
