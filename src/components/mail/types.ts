import type { EmailAccount } from "@/types/shared";

/** One file a message carries, as the message API reports it. */
export interface MailAttachment {
  filename: string;
  contentType: string;
  size: number;
  /** Path inside the user's workspace. */
  path: string;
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
}

export interface EmailMessageDetail extends EmailMessage {
  bodyHtml: string | null;
  bodyText: string | null;
}

export interface InboxEmailAccount extends EmailAccount {
  remoteFolders: string[];
}
