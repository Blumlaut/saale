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
 */

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { prisma } from "@/lib/db";
import { coderChatSlug } from "@/lib/coder/slug";
import { isNotFoundError } from "@/lib/files/errors";
import { getUploadsDir } from "@/lib/uploads";

export interface LegacySessionMove {
  userId: string;
  oldId: string;
  sessionId: string;
  method: "worktree" | "content";
  /** Where a transcript created under the new id was kept, when one existed. */
  replacedTranscript?: string;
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

/** User messages read from a chat's old Pi transcript, stopping once enough identify it. */
async function readSessionTexts(file: string, limit = 10): Promise<SessionText[]> {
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

/** JSONL files under a chat's session directory. */
async function sessionFiles(dir: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(/*turbopackIgnore: true*/ dir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
      .map((entry) => path.join(dir, entry.name));
  } catch (err) {
    if (isNotFoundError(err)) return [];
    throw err;
  }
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

/** Directory names below `root`, or none when the volume is not mounted. */
async function userDirs(root: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(/*turbopackIgnore: true*/ root, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch (err) {
    if (isNotFoundError(err)) return [];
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
 * Move `pi_sessions/<userId>/<oldId>` to the chat's current id.
 *
 * A transcript already written under the current id is moved to a sibling
 * `pi_sessions_replaced/` directory instead of being deleted, so turns from
 * after the broken deploy stay on disk.
 */
export async function migrateLegacyPiSessionDirs(
  options: {
    root?: string;
    now?: () => number;
  } = {},
): Promise<LegacySessionDirReport> {
  const root = options.root ?? path.join(getUploadsDir(), "pi_sessions");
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

  for (const userId of await userDirs(root)) {
    const allowed = byUser.get(userId);
    if (!allowed) continue;
    let entries;
    try {
      entries = await fs.readdir(/*turbopackIgnore: true*/ path.join(root, userId), {
        withFileTypes: true,
      });
    } catch (err) {
      if (isNotFoundError(err)) continue;
      throw err;
    }

    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || currentIds.has(entry.name)) continue;
      const dir = path.join(root, userId, entry.name);
      const slug = coderChatSlug(entry.name);
      const worktreeMatches = worktreeChats.get(`${userId}:${slug}`) ?? new Set<string>();
      let sessionId: string | null = null;
      let method: "worktree" | "content" = "worktree";
      if (worktreeMatches.size === 1) {
        sessionId = [...worktreeMatches][0] ?? null;
      } else {
        method = "content";
        const files = await sessionFiles(dir);
        const texts = files[0] ? await readSessionTexts(files[0]) : [];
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

  const archiveRoot = path.join(path.dirname(root), "pi_sessions_replaced");
  for (const candidate of candidates) {
    if (ambiguousIds.has(`${candidate.userId}/${candidate.oldId}`)) continue;
    const from = path.join(root, candidate.userId, candidate.oldId);
    const to = path.join(root, candidate.userId, candidate.sessionId);
    let replacedTranscript: string | undefined;
    if (await exists(to)) {
      const files = await sessionFiles(to);
      if (files.length > 0) {
        const archived = path.join(
          archiveRoot,
          candidate.userId,
          `${candidate.sessionId}-${options.now?.() ?? Date.now()}`,
        );
        await fs.mkdir(/*turbopackIgnore: true*/ path.dirname(archived), { recursive: true });
        await fs.rename(/*turbopackIgnore: true*/ to, archived);
        replacedTranscript = archived;
      } else {
        await fs.rm(/*turbopackIgnore: true*/ to, { recursive: true, force: true });
      }
    }
    try {
      await fs.rename(/*turbopackIgnore: true*/ from, to);
    } catch (err) {
      if (isNotFoundError(err)) continue;
      throw err;
    }
    report.moved.push({
      ...candidate,
      ...(replacedTranscript ? { replacedTranscript } : {}),
    });
  }

  return report;
}

/**
 * Run the session directory migration at startup, before the first chat opens.
 *
 * Failure leaves every directory where it is and logs, so a boot never dies
 * over one bad transcript.
 */
export async function migratePiSessionDirsOnBoot(source: string): Promise<void> {
  try {
    const report = await migrateLegacyPiSessionDirs();
    if (report.moved.length > 0) {
      console.warn(
        `[${source}] moved ${report.moved.length} Pi session director${report.moved.length === 1 ? "y" : "ies"} to their current chat ids`,
      );
    }
    for (const move of report.moved) {
      if (move.replacedTranscript) {
        console.warn(
          `[${source}] kept the transcript written under the new id at ${move.replacedTranscript}`,
        );
      }
    }
    for (const entry of report.ambiguous) {
      console.error(`[${source}] left ${entry} alone`);
    }
    if (report.unmatched.length > 0) {
      console.warn(
        `[${source}] ${report.unmatched.length} Pi session director${report.unmatched.length === 1 ? "y has" : "ies have"} no matching chat`,
      );
    }
  } catch (err) {
    console.error(`[${source}] Pi session directory migration failed, nothing was moved:`, err);
  }
}
