import nodemailer from "nodemailer";
import { composeMessage, type ComposeParams } from "./compose";

/**
 * Send an email via SMTP.
 *
 * Returns the raw MIME source of the message alongside its id so the caller can
 * file an identical copy in the account's Sent folder: submitting over SMTP
 * leaves no trace there on most servers, and the copy has to carry the same
 * Message-ID as the delivered message for the two to be recognised as one.
 */
export async function sendEmail(
  params: {
    account: {
      email: string;
      smtpHost: string;
      smtpPort: number;
      smtpSecure: boolean;
    };
    password: string;
  } & ComposeParams,
): Promise<{ messageId: string; raw: Buffer; date: Date }> {
  const transporter = nodemailer.createTransport({
    host: params.account.smtpHost,
    port: params.account.smtpPort,
    secure: params.account.smtpSecure,
    auth: {
      user: params.account.email,
      pass: params.password,
    },
  });

  const { account, password: _password, ...message } = params;

  // Compose the message to pin its Message-ID and Date: the transporter renders
  // its own copy for delivery, and both have to agree so the delivered message
  // and the Sent copy are one mail. The pinned id is what the caller reports.
  const { messageId, raw, date, mailOptions } = await composeMessage({
    from: account.email,
    ...message,
  });

  await transporter.sendMail({ ...mailOptions, messageId, date });

  return { messageId, raw, date };
}

/**
 * Test an SMTP connection.
 */
export async function testSmtpConnection(params: {
  host: string;
  port: number;
  secure: boolean;
  email: string;
  password: string;
}): Promise<{ success: boolean; error?: string }> {
  const transporter = nodemailer.createTransport({
    host: params.host,
    port: params.port,
    secure: params.secure,
    auth: {
      user: params.email,
      pass: params.password,
    },
  });

  try {
    await transporter.verify();
    return { success: true };
  } catch (err) {
    return {
      success: false,
      error: (err as Error).message,
    };
  }
}
