import type { EmailAccount } from "@/types/shared";

/** One file a message carries, as the message API reports it. */
export interface MailAttachment {
  filename: string;
  contentType: string;
  size: number;
  /** The id an html body names this file by, when the message shows it inline. */
  contentId?: string | null;
  /** Path inside the user's workspace, once the bytes have been written. */
  path?: string | null;
}

export interface EmailMessage {
  id: string;
  uid: string;
  fromName: string | null;
  fromEmail: string;
  to: unknown;
  cc?: string | null;
  subject: string;
  date: string;
  bodyPreview: string | null;
  bodyHtml?: string | null;
  bodyText?: string | null;
  isRead: boolean;
  isStarred: boolean;
  folder: string;
  tags: string[];
  attachments?: MailAttachment[] | null;
  accountId: string;
  /** The message sits in the account's Drafts folder. */
  isDraft?: boolean;
}

export interface EmailMessageDetail extends EmailMessage {
  bodyHtml: string | null;
  bodyText: string | null;
}

export interface InboxEmailAccount extends EmailAccount {
  remoteFolders: string[];
}

/** A mailbox the folder pane can show, whatever the server calls it. */
export type MailRole = "inbox" | "drafts" | "sent" | "archive" | "junk" | "trash";

/** The mailbox the list is showing. */
export type MailboxSelection =
  { kind: "unified"; role: MailRole } | { kind: "folder"; accountId: string; path: string };

/** One folder of an account, its sub-folders nested under it. */
export interface MailFolderNode {
  path: string;
  name: string;
  depth: number;
  total: number;
  unread: number;
  children: MailFolderNode[];
}

/** An account's folders and its role → path map, as `GET /api/email/mailboxes` reports it. */
export interface MailAccountMailboxes {
  id: string;
  email: string;
  lastSyncedAt: string | null;
  lastSyncError: string | null;
  /** The path each role resolves to on this account, null where the server has none. */
  special: Record<MailRole, string | null>;
  /** INBOX first, then the rest of the server's folders. */
  folders: MailFolderNode[];
  total: number;
  unread: number;
}

/** A role gathered across every account. */
export interface MailUnifiedMailbox {
  role: MailRole;
  total: number;
  unread: number;
  /** The folder each account keeps this role in. */
  members: Array<{ accountId: string; path: string }>;
}

/** What `GET /api/email/mailboxes` answers. */
export interface MailboxesResponse {
  accounts: MailAccountMailboxes[];
  /** One entry per role that any account holds, counted across accounts. */
  unified: MailUnifiedMailbox[];
  tags: Array<{ name: string; count: number }>;
}

/**
 * What a conversation is, in the thread query's row and in the wire shape
 * alike.
 */
export interface MailThreadFields {
  /** The thread's root id; stable across the messages of one conversation. */
  key: string;
  accountId: string;
  /** The folder the newest message sits in. */
  folder: string;
  subject: string;
  /** Senders, oldest first, without repeats. */
  participants: Array<{ name: string | null; email: string }>;
  messageCount: number;
  unreadCount: number;
  hasAttachments: boolean;
  isStarred: boolean;
  /** The newest message is a saved draft. */
  isDraft: boolean;
}

/** One conversation in the list: the thread, as the list needs it. */
export interface MailThread extends MailThreadFields {
  snippet: string;
  lastMessageId: string;
  lastDate: string;
  tags: string[];
}

/** A draft opened in the composer, as `GET /api/email/drafts/:id` reports it. */
export interface MailDraft {
  id: string;
  accountId: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
  /** The row id of the message this draft answers, when it answers one. */
  inReplyTo: string | null;
}

/** The fields `POST /api/email/drafts` stores. */
export interface MailDraftInput {
  /** Pass an existing draft's id to replace it in place. */
  id?: string | null;
  accountId: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  body: string;
  /** The row id of the message this draft answers. */
  inReplyTo?: string | null;
}
