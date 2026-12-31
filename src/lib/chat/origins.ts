/**
 * Chat origins beyond "user".
 *
 * An origin marks a chat the app opened for a job of its own. A triage chat is
 * the scout that reads one GitHub issue: it runs in the project's checkout, is
 * kept out of the chat lists, and is deleted once its reading lands.
 */
export const TRIAGE_CHAT_ORIGIN = "triage";

/** A scout the user opened from the Agents panel to ask about the main chat. */
export const SIDE_CHAT_ORIGIN = "side-chat";
