/**
 * What a chat is doing while its workspace is built.
 *
 * The first message of a coder chat makes the worktree, writes the project's
 * env files, then runs its setup script. the install that can take minutes.
 * During all of it the agent has produced nothing, so without this record the
 * chat looks stuck: the composer spins and no reply ever starts.
 *
 * Redis, not a column: this describes work in flight, it is written by the run
 * that does the work, and a record left behind by a crash has to expire on its
 * own instead of outliving the run on a chat row.
 */

import { clearChatRecord, parseChatRecord, readChatRecord, writeChatRecord } from "./chat-record";
import { SETUP_TIMEOUT_SECONDS } from "./project-config";

/** One stage of building a chat's workspace. */
export type ProvisioningStep = "worktree" | "setup";

export interface ProvisioningState {
  step: ProvisioningStep;
  /** ISO start of the current step, so the client can show how long it ran. */
  startedAt: string;
}

const PROVISIONING_PREFIX = "coder:provisioning:";

/**
 * Comfortably longer than a setup script is allowed to run, so the record of a
 * live setup never expires under it, while a crashed one still clears itself.
 */
const PROVISIONING_TTL_SECONDS = SETUP_TIMEOUT_SECONDS * 2;

const STEPS: readonly ProvisioningStep[] = ["worktree", "setup"];

/** The record's name in a log line. */
const LABEL = "provisioning step";

function isStep(value: unknown): value is ProvisioningStep {
  return STEPS.includes(value as ProvisioningStep);
}

/**
 * A stored record, or null for anything that is not one.
 *
 * A record written by an older version can have a step this one does not know;
 * the callers show a hint, so they must not be handed a step they cannot name.
 */
export function parseProvisioning(raw: string | null): ProvisioningState | null {
  return parseChatRecord(raw, "provisioning record", ({ step, startedAt }) => {
    if (!isStep(step)) return null;
    if (typeof startedAt !== "string" || Number.isNaN(Date.parse(startedAt))) return null;

    return { step, startedAt };
  });
}

/** Record that this chat is now at `step`. */
export async function setProvisioningStep(
  sessionId: string,
  step: ProvisioningStep,
): Promise<void> {
  const state: ProvisioningState = { step, startedAt: new Date().toISOString() };
  await writeChatRecord({
    prefix: PROVISIONING_PREFIX,
    sessionId,
    value: state,
    ttlSeconds: PROVISIONING_TTL_SECONDS,
    label: LABEL,
  });
}

/** What this chat is building right now, or null when it is not building any. */
export async function getProvisioning(sessionId: string): Promise<ProvisioningState | null> {
  return parseProvisioning(await readChatRecord(PROVISIONING_PREFIX, sessionId, LABEL));
}

/** Drop the record once the workspace is ready (or the build gave up). */
export async function clearProvisioning(sessionId: string): Promise<void> {
  await clearChatRecord(PROVISIONING_PREFIX, sessionId, LABEL);
}
