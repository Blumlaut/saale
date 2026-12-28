/**
 * The record of a setup script that failed in a new checkout.
 *
 * A failing script does not block the chat. the checkout exists, so the agent
 * starts anyway. That leaves the failure silent: no reply ever says the install
 * broke, and the agent works in a tree with no dependencies. This record is what
 * the chat's sidebar reads to say so, and it is kept out of the session row
 * because the next successful build clears it.
 *
 * Redis, like the provisioning record: the failure belongs to a build, is
 * written by the run that did it, and a stale one must not outlive the project's
 * own fix forever.
 */

import { clearChatRecord, parseChatRecord, readChatRecord, writeChatRecord } from "./chat-record";

/** What a failed setup script says about itself. */
export interface SetupFailure {
  /** Exit status of the script, null when it never got to run. */
  exitCode: number | null;
  /** The tail of what it printed, which is where the error is. */
  output: string;
  /** ISO time of the failure, so the panel can date it. */
  failedAt: string;
}

const SETUP_FAILURE_PREFIX = "coder:setup-failure:";

/**
 * Long enough that a user who comes back the next day still sees why their
 * worktree is half-built, short enough that a repo nobody fixed forgets.
 */
const SETUP_FAILURE_TTL_SECONDS = 30 * 24 * 60 * 60;

/** The record's name in a log line. */
const LABEL = "setup failure";

/**
 * A stored record, or null for anything that is not one.
 *
 * Written by one version and read by another, so a record with a field missing
 * or of the wrong type is no record: the sidebar has to be able to trust what it
 * shows. An empty output is allowed. a script can fail without printing.
 */
export function parseSetupFailure(raw: string | null): SetupFailure | null {
  return parseChatRecord(raw, "setup failure record", ({ exitCode, output, failedAt }) => {
    if (typeof exitCode !== "number" && exitCode !== null) return null;
    if (typeof output !== "string") return null;
    if (typeof failedAt !== "string" || Number.isNaN(Date.parse(failedAt))) return null;

    return { exitCode, output, failedAt };
  });
}

/** Keep what a failed setup script said, so the chat can show it later. */
export async function recordSetupFailure(
  sessionId: string,
  failure: { exitCode: number | null; output: string },
): Promise<void> {
  const record: SetupFailure = {
    exitCode: failure.exitCode,
    output: failure.output,
    failedAt: new Date().toISOString(),
  };
  await writeChatRecord({
    prefix: SETUP_FAILURE_PREFIX,
    sessionId,
    value: record,
    ttlSeconds: SETUP_FAILURE_TTL_SECONDS,
    label: LABEL,
  });
}

/** The setup failure this chat's workspace has, or null when it has none. */
export async function getSetupFailure(sessionId: string): Promise<SetupFailure | null> {
  return parseSetupFailure(await readChatRecord(SETUP_FAILURE_PREFIX, sessionId, LABEL));
}

/** Drop the record once a build runs the setup script successfully. */
export async function clearSetupFailure(sessionId: string): Promise<void> {
  await clearChatRecord(SETUP_FAILURE_PREFIX, sessionId, LABEL);
}
