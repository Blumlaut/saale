import { prisma } from "@/lib/db";
import { formatDateTimeValue, summarizeToolAction } from "./tool-infos";
import { resolveToolSummary } from "./tool-summary-resolver";

/**
 * Server-side approval summary resolver.
 *
 * The client-safe {@link summarizeToolAction} covers calls whose arguments
 * already say what they are about (to/subject for mail_send, title for
 * calendar_create, …). But several approval-worthy tools only carry an ID
 * (calendar_delete, task_delete, chat_respond, job_run, …). the user cannot
 * judge "what is this about" from a bare ID, so this module resolves the
 * subject from the user's own records and folds it into the summary line.
 *
 * Every query is scoped to `userId`. an approval card must never leak
 * another user's data, even if an attacker submits a guessed ID.
 */

/**
 * Resolve a human-facing subject for a tool call, or null when the tool has
 * nothing to add (no summary derivable, or the referenced record is not
 * found / belongs to someone else).
 */
type SubjectResolver = (userId: string, args: Record<string, unknown>) => Promise<string | null>;

function str(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

function ids(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

const SUBJECT_RESOLVERS: Record<string, SubjectResolver> = {
  calendar_delete: async (userId, args) => {
    const event = await ownedEvent(userId, str(args.id));
    if (!event) return null;
    const start = formatDateTimeValue(event.dtStart.toISOString());
    return `Delete event "${event.summary}"${start ? `. ${start}` : ""}`;
  },
  calendar_update: async (userId, args) => {
    // summarizeToolAction covers the case where the new title is in the args.
    if (str(args.summary)) return null;
    const event = await ownedEvent(userId, str(args.id));
    return event ? `Update event "${event.summary}"` : null;
  },
  task_delete: async (userId, args) => {
    const title = await taskTitle(userId, str(args.taskId));
    return title ? `Delete task "${title}"` : null;
  },
  task_update: async (userId, args) => {
    if (str(args.title)) return null;
    const title = await taskTitle(userId, str(args.taskId));
    return title ? `Update task "${title}"` : null;
  },
  chat_respond: async (userId, args) => {
    const title = await chatTitle(userId, str(args.sessionId));
    return title ? `Send a message in chat "${title}"` : null;
  },
  chat_delete: async (userId, args) => {
    const title = await chatTitle(userId, str(args.sessionId));
    return title ? `Delete chat "${title}"` : null;
  },
  mail_delete: async (userId, args) =>
    summarizeEmailIds(userId, ids(args.ids), (n) => `Delete ${n} email${n === 1 ? "" : "s"}`),
  mail_tag: async (userId, args) =>
    summarizeEmailIds(userId, ids(args.ids), (n) => `Tag ${n} email${n === 1 ? "" : "s"}`),
  mail_move: async (userId, args) => {
    const folder = str(args.folder);
    return summarizeEmailIds(
      userId,
      ids(args.ids),
      (n) => `Move ${n} email${n === 1 ? "" : "s"}${folder ? ` to "${folder}"` : ""}`,
    );
  },
  job_run: async (userId, args) => {
    const job = await jobName(userId, str(args.id));
    return job ? `Run job "${job}" now` : null;
  },
  job_enable: async (userId, args) => {
    const enabled = typeof args.enabled === "boolean" ? args.enabled : null;
    if (enabled === null) return null;
    const job = await jobName(userId, str(args.id));
    return job ? `${enabled ? "Enable" : "Disable"} job "${job}"` : null;
  },
  job_update: async (userId, args) => {
    const job = await jobName(userId, str(args.id));
    return job ? `Update job "${job}"` : null;
  },
  job_delete: async (userId, args) => {
    const job = await jobName(userId, str(args.id));
    return job ? `Delete job "${job}"` : null;
  },
  infra_remove_machine: async (userId, args) => {
    const id = str(args.id);
    if (!id) return null;
    const machine = await prisma.infraMachine.findFirst({
      where: { id, userId },
      select: { name: true },
    });
    return machine ? `Remove machine "${machine.name}" and its notes` : null;
  },
};

/** A job the caller owns, named the way its type reads when it has no name. */
async function jobName(userId: string, id: string | null): Promise<string | null> {
  if (!id) return null;
  const job = await prisma.queueTask.findFirst({
    where: { id, userId },
    select: { name: true, type: true },
  });
  return job ? (job.name ?? job.type) : null;
}

/** The title of a row the caller owns. */
async function ownedTitle(
  userId: string,
  id: string | null,
  find: (where: { id: string; userId: string }) => Promise<{ title: string | null } | null>,
): Promise<string | null> {
  if (!id) return null;
  const row = await find({ id, userId });
  return row?.title ?? null;
}

/** The title of a task the caller owns. */
function taskTitle(userId: string, id: string | null): Promise<string | null> {
  return ownedTitle(userId, id, (where) =>
    prisma.task.findFirst({ where, select: { title: true } }),
  );
}

/** The title of a chat the caller owns. */
function chatTitle(userId: string, id: string | null): Promise<string | null> {
  return ownedTitle(userId, id, (where) =>
    prisma.chatSession.findFirst({ where, select: { title: true } }),
  );
}

/** An event the caller owns, by its title and when it starts. */
async function ownedEvent(userId: string, id: string | null) {
  if (!id) return null;
  return prisma.calendarEvent.findFirst({
    where: { id, calendar: { account: { userId } } },
    select: { summary: true, dtStart: true },
  });
}

/** One line about the caller's emails among the ids given, by the verb the tool does. */
async function summarizeEmailIds(
  userId: string,
  emailIds: string[],
  verb: (n: number) => string,
): Promise<string | null> {
  if (emailIds.length === 0) return null;
  const emails = await prisma.emailMessage.findMany({
    where: { id: { in: emailIds }, account: { userId } },
    select: { subject: true, fromEmail: true },
  });
  return emails.length === 0 ? null : summarizeEmails(emails, verb);
}

/** "Delete 1 email. \"Re: Invoice\" from jane@example.com" (first of N for many). */
function summarizeEmails(
  emails: { subject: string; fromEmail: string }[],
  verb: (n: number) => string,
): string {
  const n = emails.length;
  const first = emails[0];
  if (!first) return verb(n);
  const head = verb(n) + `. "${first.subject}" from ${first.fromEmail}`;
  return n > 1 ? `${head} (and ${n - 1} more)` : head;
}

/**
 * One-line "what is this call about" for an approval request.
 *
 * Combines the client-safe argument summary with, where the call only carries
 * an ID, a lookup of the referenced record in the user's own data. Never
 * throws. a failure simply yields null and the dialog falls back to the
 * labeled arguments.
 */
export async function resolveApprovalSummary(
  userId: string,
  toolName: string,
  args: Record<string, unknown>,
): Promise<string | null> {
  try {
    // Infra tools resolve the machine name from an ID. the shared resolver
    // already handles that and the catalog templates. Tools with a dedicated
    // subject resolver win (a template with an unresolved placeholder is
    // worse than no summary).
    if (toolName.startsWith("infra_")) {
      const resolver = SUBJECT_RESOLVERS[toolName];
      if (resolver) return await resolver(userId, args);
      return await resolveToolSummary(toolName, args, userId);
    }

    const base = summarizeToolAction(toolName, args);
    const resolver = SUBJECT_RESOLVERS[toolName];
    if (!resolver) return base;

    const subject = await resolver(userId, args);
    return subject ?? base;
  } catch (err) {
    console.error(`Failed to resolve approval summary for ${toolName}:`, err);
    return null;
  }
}
