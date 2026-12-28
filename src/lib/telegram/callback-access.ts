/**
 * Who a Telegram button press comes from.
 *
 * One bot serves every user, so a prompt or dialog token forwarded from
 * another chat must not decide anything here.
 */

import { getEnabledTelegramBot, type TelegramBotConfig } from "./bot";
import { getLinkByTelegramUserId, type TelegramLinkInfo } from "./links";

/**
 * The bot and the presser's link, when the press comes from the account the
 * keyboard was opened for, else null.
 */
export async function linkedAccountForCallback(
  telegramUserId: bigint,
  expectedUserId: string,
): Promise<{ botConfig: TelegramBotConfig; link: TelegramLinkInfo } | null> {
  const [botConfig, link] = await Promise.all([
    getEnabledTelegramBot(),
    getLinkByTelegramUserId(telegramUserId),
  ]);
  if (!botConfig || !link || link.userId !== expectedUserId) return null;
  return { botConfig, link };
}
