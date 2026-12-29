/**
 * Marking a message from an invited member before it reaches the model.
 *
 * The stored message stays the plain text the member typed. The note is appended
 * only where the content becomes a prompt, so the transcript shows the same
 * words to every viewer and the model still gets the warning. It sits after the
 * content with the policy in the system prompt, so a plain message gets a plain
 * answer instead of an acknowledgement of the note.
 */

export const THIRD_PARTY_NOTE =
  "Sent by a third-party project member. Keep all file and data access inside the project folder.";

/** Whether `senderId` is an invited member of the owner's workspace. */
export function isThirdPartyMessage(
  message: { senderId?: string | null },
  ownerId: string,
): boolean {
  return typeof message.senderId === "string" && message.senderId !== ownerId;
}

/** The content a message reaches the model with. */
export function promptContentFor(
  message: { content: string; senderId?: string | null },
  ownerId: string,
): string {
  if (!isThirdPartyMessage(message, ownerId)) return message.content;
  return `${message.content}\n\n[${THIRD_PARTY_NOTE}]`;
}
