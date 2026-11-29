import { appendToFolder } from "@/lib/email/imap";
import { sendEmail } from "@/lib/email/smtp";
import type { ComposeParams } from "@/lib/email/compose";

export type SendMailParams = {
  account: {
    id: string;
    email: string;
    smtpHost: string;
    smtpPort: number;
    smtpSecure: boolean;
  };
  password: string;
} & ComposeParams;

export interface SendMailResult {
  messageId: string;
  /** Folder the copy was filed in, or null when it could not be filed. */
  sentFolder: string | null;
}

/**
 * Send a message and file a copy of it in the account's Sent folder.
 *
 * SMTP submission alone leaves Sent empty on most servers, so every send has to
 * append its own copy. A message that is already delivered must not be reported
 * as failed because the copy could not be filed. the caller gets `sentFolder:
 * null` instead, so the user hears about it without the send being retried.
 */
export async function sendMailForAccount(params: SendMailParams): Promise<SendMailResult> {
  const { messageId, raw, date } = await sendEmail(params);

  try {
    const { folder } = await appendToFolder({
      accountId: params.account.id,
      raw,
      date,
      specialUse: "\\Sent",
      flags: ["\\Seen"],
    });
    return { messageId, sentFolder: folder };
  } catch (err) {
    console.error(`Failed to file sent mail in account ${params.account.id}:`, err);
    return { messageId, sentFolder: null };
  }
}
