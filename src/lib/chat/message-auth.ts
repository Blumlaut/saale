/** Who may rewrite or remove a message in a shared chat. */

/** The sender of a message. A legacy row with no sender belongs to the owner. */
export function isMessageSender(
  message: { senderId?: string | null },
  viewerId: string,
  isOwner: boolean,
): boolean {
  return message.senderId ? message.senderId === viewerId : isOwner;
}

/** Removing a message is the sender's job. The owner may clean up any. */
export function canRemoveMessage(
  message: { senderId?: string | null },
  viewerId: string,
  isOwner: boolean,
): boolean {
  return isOwner || (typeof message.senderId === "string" && message.senderId === viewerId);
}
