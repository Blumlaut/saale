/**
 * Moves Pi sessions left under a chat's old id after the short-id remap.
 *
 * Chat transcripts live at `pi_sessions/<userId>/<ChatSession.id>`, and the
 * short-id migration changed every `ChatSession.id` on disk left the old
 * directory behind. A chat opened after that migration would start with an
 * empty transcript, which is indistinguishable from losing its history.
 *
 * The old id cannot be derived from the new one, so a directory is matched by
 * the two things that still line up: a coder chat's worktree slug (the old id's
 * prefix) or the content and timestamp of messages the database kept.
 *
 * A transcript carries the directory it was written in, so a moved one has to
 * have that header rewritten, and one already written under the new id is
 * merged rather than dropped: see `./session-transcripts`.
 */

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { prisma } from "@/lib/db";
import { coderChatSlug } from "@/lib/coder/slug";
import { isNotFoundError } from "@/lib/files/errors";
import {
  childDirs,
  repairSessionDir,
  repairSessionDirs,
  sessionsRoot,
  transcriptFiles,
  type TranscriptDirRepair,
} from "@/lib/pi/session-transcripts";

export interface LegacySessionMove {
  userId: string;
  oldId: string;
  sessionId: string;
  method: "worktree" | "content";
  /** What the chat's directory needed after the move: cwd fixes and merges. */
  repair: TranscriptDirRepair;
}

export interface LegacySessionDirReport {
  moved: LegacySessionMove[];
  /** Old directories no current chat could be matched to. */
  unmatched: string[];
  /** An old directory matched more than one chat, or two matched one chat. */
  ambiguous: string[];
}

interface SessionText {
  text: string;
  timestamp: number | null;
}

/** Content keyed by length and digest, which is enough to tell 2k messages apart cheaply. */
function textKey(text: string): string {
  return `${text.length}:${createHash("md5").update(text).digest("hex")}`;
}

/** Text parts of one Pi JSONL message, as stored without tool or thinking blocks. */
function messageTexts(content: unknown): string[] {
  if (typeof content === "string") return content.trim() ? [content] : [];
  if (!Array.isArray(content)) return [];
  const texts: string[] = [];
  for (const part of content) {
    if (
      part &&
      typeof part === "object" &&
      "type" in part &&
      part.type === "text" &&
      "text" in part &&
      typeof part.text === "string" &&
      part.text.trim()
    ) {
      texts.push(part.text);
    }
  }
  return texts;
}

/** How many user messages of a legacy transcript are read to match it to a chat. */
const MAX_MATCH_TEXTS = 10;

/** User messages read from a chat's old Pi transcript, stopping once enough identify it. */
async function readSessionTexts(file: string, limit = MAX_MATCH_TEXTS): Promise<SessionText[]> {
  const texts: SessionText[] = [];
  const lines = readline.createInterface({
    input: createReadStream(/*turbopackIgnore: true*/ file, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });
  try {
    for await (const line of lines) {
      if (!/"role"\s*:\s*"user"/.test(line)) continue;
      let entry: unknown;
      try {
        entry = JSON.parse(line);
      } catch (err) {
        console.error(`Failed to parse a line of Pi session ${file}:`, err);
        continue;
      }
      if (!entry || typeof entry !== "object") continue;
      if ("type" in entry && entry.type !== "message") continue;
      const message = "message" in entry ? entry.message : null;
      if (!message || typeof message !== "object") continue;
      if (!("role" in message) || message.role !== "user") continue;
      const timestamp =
        "timestamp" in entry && typeof entry.timestamp === "string"
          ? Date.parse(entry.timestamp)
          : null;
      const content = "content" in message ? message.content : undefined;
      for (const text of messageTexts(content)) {
        texts.push({ text, timestamp: Number.isFinite(timestamp) ? timestamp : null });
        if (texts.length >= limit) return texts;
      }
    }
  } finally {
    lines.close();
  }
  return texts;
}

async function exists(target: string): Promise<boolean> {
  try {
    await fs.stat(/*turbopackIgnore: true*/ target);
    return true;
  } catch (err) {
    if (isNotFoundError(err)) return false;
    throw err;
  }
}

/** How far a Pi message may sit from the database row it was saved as. */
const MAX_TIMESTAMP_DRIFT_MS = 30 * 60_000;

interface ChatMatch {
  sessionId: string | null;
  ambiguous: string[];
}

/** Pick the chat whose saved message times line up best with the transcript. */
function bestChatForTexts(
  texts: SessionText[],
  messagesByKey: Map<string, Map<string, Date[]>>,
  allowed: ReadonlySet<string>,
): ChatMatch {
  const scores = new Map<string, { hits: number; drift: number }>();
  for (const { text, timestamp } of texts) {
    const bySession = messagesByKey.get(textKey(text));
    if (!bySession) continue;
    for (const [sessionId, savedAt] of bySession) {
      if (!allowed.has(sessionId)) continue;
      const score = scores.get(sessionId) ?? { hits: 0, drift: Number.POSITIVE_INFINITY };
      score.hits += 1;
      if (timestamp !== null) {
        for (const saved of savedAt) {
          score.drift = Math.min(score.drift, Math.abs(timestamp - saved.getTime()));
        }
      }
      scores.set(sessionId, score);
    }
  }
  const ranked = [...scores.entries()].sort(([, a], [, b]) => b.hits - a.hits || a.drift - b.drift);
  const best = ranked[0];
  if (!best) return { sessionId: null, ambiguous: [] };
  if (best[1].drift > MAX_TIMESTAMP_DRIFT_MS) return { sessionId: null, ambiguous: [] };
  const next = ranked[1];
  if (!next) return { sessionId: best[0], ambiguous: [] };
  if (best[1].hits > next[1].hits) return { sessionId: best[0], ambiguous: [] };
  if (best[1].drift + 1_000 < next[1].drift) return { sessionId: best[0], ambiguous: [] };
  return {
    sessionId: null,
    ambiguous: ranked
      .filter(([, score]) => score.hits === best[1].hits)
      .map(([sessionId]) => sessionId),
  };
}

/**
 * Move `pi_sessions/<userId>/<oldId>` to the chat's current id and repair it.
 *
 * A transcript already written under the current id is merged in rather than
 * dropped, and the merged-in files are kept in `pi_sessions_replaced/`.
 */
export async function migrateLegacyPiSessionDirs(
  options: {
    root?: string;
    now?: () => number;
  } = {},
): Promise<LegacySessionDirReport> {
  const root = options.root ?? sessionsRoot();
  const report: LegacySessionDirReport = { moved: [], unmatched: [], ambiguous: [] };

  const sessions = await prisma.chatSession.findMany({ select: { id: true, userId: true } });
  if (sessions.length === 0) return report;

  const currentIds = new Set(sessions.map((session) => session.id));
  const byUser = new Map<string, Set<string>>();
  const userBySession = new Map<string, string>();
  for (const session of sessions) {
    const ids = byUser.get(session.userId) ?? new Set<string>();
    ids.add(session.id);
    byUser.set(session.userId, ids);
    userBySession.set(session.id, session.userId);
  }

  const worktrees = await prisma.coderWorktree.findMany({
    select: { sessionId: true, path: true },
  });
  const worktreeChats = new Map<string, Set<string>>();
  for (const worktree of worktrees) {
    const slug = path.basename(worktree.path);
    const userId = userBySession.get(worktree.sessionId);
    if (!userId) continue;
    const key = `${userId}:${slug}`;
    const chats = worktreeChats.get(key) ?? new Set<string>();
    chats.add(worktree.sessionId);
    worktreeChats.set(key, chats);
  }

  const userMessages = await prisma.chatMessage.findMany({
    where: { role: "user" },
    select: { sessionId: true, content: true, createdAt: true },
  });
  const messagesByKey = new Map<string, Map<string, Date[]>>();
  for (const message of userMessages) {
    if (!message.content.trim()) continue;
    const key = textKey(message.content);
    const bySession = messagesByKey.get(key) ?? new Map<string, Date[]>();
    const savedAt = bySession.get(message.sessionId) ?? [];
    savedAt.push(message.createdAt);
    bySession.set(message.sessionId, savedAt);
    messagesByKey.set(key, bySession);
  }

  const candidates: {
    userId: string;
    oldId: string;
    sessionId: string;
    method: "worktree" | "content";
  }[] = [];
  const matchedTargets = new Map<string, { userId: string; oldIds: string[] }>();

  for (const userId of await childDirs(root)) {
    const allowed = byUser.get(userId);
    if (!allowed) continue;
    let entries;
    try {
      entries = await fs.readdir(
        /*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ root, userId),
        {
          withFileTypes: true,
        },
      );
    } catch (err) {
      if (isNotFoundError(err)) continue;
      throw err;
    }

    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || currentIds.has(entry.name)) continue;
      const dir = path.join(/*turbopackIgnore: true*/ root, userId, entry.name);
      const slug = coderChatSlug(entry.name);
      const worktreeMatches = worktreeChats.get(`${userId}:${slug}`) ?? new Set<string>();
      let sessionId: string | null = null;
      let method: "worktree" | "content" = "worktree";
      if (worktreeMatches.size === 1) {
        sessionId = [...worktreeMatches][0] ?? null;
      } else {
        method = "content";
        const texts = await readDirUserTexts(dir);
        const match = bestChatForTexts(texts, messagesByKey, allowed);
        if (match.ambiguous.length > 0) {
          report.ambiguous.push(`${userId}/${entry.name} matches ${match.ambiguous.join(", ")}`);
          continue;
        }
        sessionId = match.sessionId;
      }
      if (!sessionId) {
        report.unmatched.push(`${userId}/${entry.name}`);
        continue;
      }
      candidates.push({ userId, oldId: entry.name, sessionId, method });
      const targetKey = JSON.stringify([userId, sessionId]);
      const target = matchedTargets.get(targetKey) ?? { userId, oldIds: [] };
      target.oldIds.push(entry.name);
      matchedTargets.set(targetKey, target);
    }
  }

  const ambiguousIds = new Set<string>();
  for (const { userId, oldIds } of matchedTargets.values()) {
    if (oldIds.length <= 1) continue;
    for (const oldId of oldIds) {
      ambiguousIds.add(`${userId}/${oldId}`);
      report.ambiguous.push(`${userId}/${oldId} matches ${oldIds.join(", ")}`);
    }
  }

  for (const candidate of candidates) {
    if (ambiguousIds.has(`${candidate.userId}/${candidate.oldId}`)) continue;
    const from = path.join(/*turbopackIgnore: true*/ root, candidate.userId, candidate.oldId);
    const to = path.join(/*turbopackIgnore: true*/ root, candidate.userId, candidate.sessionId);
    try {
      await moveSessionDir(from, to);
    } catch (err) {
      if (isNotFoundError(err)) continue;
      console.error(`Failed to move Pi session directory ${from} to ${to}:`, err);
      continue;
    }
    const repair = await repairSessionDir(to, options);
    report.moved.push({ ...candidate, repair });
  }

  return report;
}

/**
 * Move the forms in an old session directory into the chat's current one.
 *
 * A missing target takes the whole directory. An existing one keeps its
 * transcripts and gains the old ones beside them; `repairSessionDir` then
 * merges the lot. A name already taken there gets a suffix.
 */
async function moveSessionDir(from: string, to: string): Promise<void> {
  if (!(await exists(to))) {
    await fs.rename(/*turbopackIgnore: true*/ from, to);
    return;
  }
  await fs.mkdir(/*turbopackIgnore: true*/ to, { recursive: true });
  const names = await listFiles(from);
  for (const name of names) {
    const dest = await freeName(to, name);
    await fs.rename(
      /*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ from, name),
      dest,
    );
  }
  const left = await listFiles(from);
  if (left.length === 0) {
    await fs.rm(/*turbopackIgnore: true*/ from, { recursive: true, force: true });
  }
}

async function listFiles(dir: string): Promise<string[]> {
  const entries = await fs.readdir(/*turbopackIgnore: true*/ dir, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();
}

async function freeName(dir: string, name: string): Promise<string> {
  const taken = new Set(await listFiles(dir));
  if (!taken.has(name)) return path.join(/*turbopackIgnore: true*/ dir, name);
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let n = 2; ; n += 1) {
    const candidate = `${stem}-${n}${ext}`;
    if (!taken.has(candidate)) return path.join(/*turbopackIgnore: true*/ dir, candidate);
  }
}

/** User messages of every transcript in a legacy directory, for matching. */
async function readDirUserTexts(dir: string): Promise<SessionText[]> {
  const texts: SessionText[] = [];
  for (const name of await transcriptFiles(dir)) {
    const remaining = MAX_MATCH_TEXTS - texts.length;
    if (remaining <= 0) break;
    texts.push(
      ...(await readSessionTexts(path.join(/*turbopackIgnore: true*/ dir, name), remaining)),
    );
  }
  return texts;
}

/**
 * Run the session directory migration at startup, before the first chat opens.
 *
 * Failure leaves every directory where it is and logs, so a boot never dies
 * over one bad transcript.
 */
export async function migratePiSessionDirsOnBoot(source: string): Promise<void> {
  let report: LegacySessionDirReport | null = null;
  try {
    report = await migrateLegacyPiSessionDirs();
  } catch (err) {
    console.error(`[${source}] Pi session directory migration failed, nothing was moved:`, err);
  }
  if (report) {
    if (report.moved.length > 0) {
      console.warn(
        `[${source}] moved ${report.moved.length} Pi session director${report.moved.length === 1 ? "y" : "ies"} to their current chat ids`,
      );
    }
    for (const move of report.moved) logRepair(source, move.sessionId, move.repair);
    for (const entry of report.ambiguous) {
      console.error(`[${source}] left ${entry} alone`);
    }
    if (report.unmatched.length > 0) {
      console.warn(
        `[${source}] ${report.unmatched.length} Pi session director${report.unmatched.length === 1 ? "y has" : "ies have"} no matching chat`,
      );
    }
  }

  // Every other chat directory, including ones a previous boot moved early.
  try {
    for (const repair of await repairSessionDirs())
      logRepair(source, path.basename(repair.dir), repair);
  } catch (err) {
    console.error(`[${source}] Pi transcript repair failed, nothing was changed:`, err);
  }
}

function logRepair(source: string, sessionId: string, repair: TranscriptDirRepair): void {
  if (repair.cwdFixed.length > 0) {
    console.warn(
      `[${source}] pointed ${repair.cwdFixed.length} Pi transcript${repair.cwdFixed.length === 1 ? "" : "s"} of ${sessionId} at their chat directory`,
    );
  }
  if (repair.merged.length > 1) {
    console.warn(
      `[${source}] merged ${repair.merged.length} Pi transcripts of ${sessionId} into one`,
    );
  }
  if (repair.archiveDir) {
    console.warn(
      `[${source}] kept the merged-in transcripts of ${sessionId} at ${repair.archiveDir}`,
    );
  }
}
