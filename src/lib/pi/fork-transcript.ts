/**
 * Copying a chat's transcript up to one of its answers.
 *
 * A fork's new chat gets its own directory, and Pi's `createBranchedSession()`
 * writes the path from the first entry to the one the fork ends on there. That
 * is the whole copy: compaction summaries, tool results and the model changes
 * along the way come with it, so the forked chat continues a transcript the
 * agent can actually read.
 *
 * The cut ends at the last entry of the turn the user picked. A turn's tool
 * results follow its assistant message, and a call left without its result is a
 * context the provider rejects.
 */

import fs from "node:fs/promises";
import path from "node:path";
import {
  SessionManager,
  type SessionEntry,
  type SessionMessageEntry,
} from "@earendil-works/pi-coding-agent";
import {
  isAssistantMessage,
  isUserMessage,
  messageText,
  toolCallIdsOf,
} from "./transcript-entries";

/** An assistant turn as the DB saved it, which is what the transcript is matched against. */
export interface ForkedTurn {
  content: string;
  /** The ids of the tool calls the turn made. */
  toolCallIds: readonly string[];
}

export interface ForkTranscriptOptions {
  /** The chat being forked, whose JSONL file is read. */
  sourceDir: string;
  /** The new chat's directory, where the branch is written. */
  targetDir: string;
  /** The source chat's assistant turns, in order, cut at the fork point. */
  turns: readonly ForkedTurn[];
  /** Position of the fork point among `turns`. */
  forkIndex: number;
}

/** The transcript holds no entry for the turn a fork was asked to end on. */
export class ForkPointMissingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ForkPointMissingError";
  }
}

/**
 * Write the forked branch into `targetDir`.
 *
 * @returns the new transcript's path, or null when the chat has no transcript
 *   on disk (a chat built before Pi wrote one, or rows copied from a share).
 */
export async function forkTranscript(options: ForkTranscriptOptions): Promise<string | null> {
  const sourceFile = await newestTranscript(options.sourceDir);
  if (!sourceFile) return null;

  // The second argument is the directory `createBranchedSession()` writes into.
  // The third makes the new header name that directory as its cwd: Pi's session
  // discovery skips a file whose header cwd is elsewhere, so a forked chat whose
  // header still named the chat it came from would resume an empty transcript.
  const manager = SessionManager.open(sourceFile, options.targetDir, options.targetDir);
  const branch = manager.getBranch();
  const assistantEntries = branch.filter(isAssistantMessage);

  const entry = findForkEntry(assistantEntries, options.turns, options.forkIndex);
  if (!entry) {
    throw new ForkPointMissingError(
      `No transcript entry for turn ${options.forkIndex} of ${sourceFile}`,
    );
  }

  return manager.createBranchedSession(turnTail(branch, entry).id) ?? null;
}

/** The chat's transcript file. Pi names it by timestamp, so the last sorts newest. */
async function newestTranscript(dir: string): Promise<string | null> {
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch (err) {
    if (err instanceof Error && "code" in err && err.code === "ENOENT") return null;
    throw err;
  }

  const transcripts = names.filter((name) => name.endsWith(".jsonl")).sort();
  const newest = transcripts[transcripts.length - 1];
  return newest ? path.join(dir, newest) : null;
}

/**
 * The entry the turn at `forkIndex` became.
 *
 * Tool call ids are exact, so a turn that called a tool is found by one. A turn
 * that only spoke is paired by position and checked against its text, with the
 * closest matching entry standing in when the transcript and the rows have
 * drifted (an unprompted message, a prompt template the transcript expanded).
 */
function findForkEntry(
  entries: readonly SessionMessageEntry[],
  turns: readonly ForkedTurn[],
  forkIndex: number,
): SessionMessageEntry | null {
  const turn = turns[forkIndex];
  if (!turn) return null;

  const wanted = new Set(turn.toolCallIds);
  if (wanted.size > 0) {
    const byTool = entries.find((entry) => toolCallIdsOf(entry).some((id) => wanted.has(id)));
    if (byTool) return byTool;
  }

  const text = turn.content.trim();
  const aligned = entries[forkIndex];
  if (aligned && messageText(aligned).trim() === text) return aligned;

  let closest: SessionMessageEntry | null = null;
  let closestDistance = Infinity;
  entries.forEach((entry, index) => {
    if (messageText(entry).trim() !== text) return;
    const distance = Math.abs(index - forkIndex);
    if (distance < closestDistance) {
      closest = entry;
      closestDistance = distance;
    }
  });
  return closest;
}

/**
 * The last entry of a turn: its assistant message, then every entry the turn
 * left after it up to the next thing the user said.
 */
function turnTail(branch: readonly SessionEntry[], entry: SessionMessageEntry): SessionEntry {
  let index = branch.findIndex((candidate) => candidate.id === entry.id);
  if (index === -1) return entry;
  while (index + 1 < branch.length && !isUserMessage(branch[index + 1]!)) index++;
  return branch[index]!;
}
