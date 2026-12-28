import { syncCalendarAccount } from "@/lib/calendar/sync";
import type { FieldDef } from "@/lib/queue/job-schemas";
import { resolveUserAccountIds } from "@/lib/queue/user-isolation";
import { accountField, type JobHandlerParams } from "./_helpers";

export const metadata = {
  type: "calendar_sync",
  label: "Calendar Sync",
  description: "Sync events from connected CalDAV accounts",
  icon: "Calendar",
  defaultCron: "*/15 * * * *",
  usesAi: false,
} as const;

export const fields: FieldDef[] = [
  accountField("Account", "Leave empty to sync all enabled accounts"),
];

export async function handler(params: JobHandlerParams) {
  const { config, userId } = params;
  const accountIds = await resolveUserAccountIds(
    "calendar",
    userId,
    config.accountId as string | undefined,
  );

  if (config.accountId) {
    const result = await syncCalendarAccount(config.accountId as string);
    return JSON.stringify(result);
  }

  const results = await Promise.all(accountIds.map((id) => syncCalendarAccount(id)));
  return JSON.stringify({
    accounts: results.length,
    results,
  });
}
