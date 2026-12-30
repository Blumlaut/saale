/**
 * A chat's Pi transcript lives at `pi_sessions/<userId>/<chatId>/`.
 *
 * Pi resumes only the newest `.jsonl` in a session directory, and only when
 * that file's header names the directory as its `cwd`. A directory holding two
 * transcripts therefore loses the older one, and a transcript whose header still
 * names an old directory is skipped, which reads as an empty conversation.
 *
 * These helpers keep a session directory in the shape Pi expects: one
 * transcript, header pointing at the directory it sits in, every line kept.
 */

import { once } from "node:events";
import { createReadStream, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { isNotFoundError } from "@/lib/files/errors";
import { getUploadsDir } from "@/lib/uploads";

export interface TranscriptHeader {
  type: "session";
  id: string;
  cwd?: string;
  timestamp?: string;
  [key: string]: unknown;
}

export interface SessionTranscript {
  file: string;
  header: TranscriptHeader;
  /** Sort key: when the session this file holds was started. */
  startedAt: number;
}

/** What repairing one chat directory changed. */
export interface TranscriptDirRepair {
  dir: string;
  /** Files whose header pointed at another directory. */
  cwdFixed: string[];
  /** Transcripts merged into the oldest file, oldest first. */
  merged: string[];
  /** Where the merged-in transcripts were moved, when any were. */
  archiveDir?: string;
  /** Files that are not a Pi session and were left where they are. */
  unreadable: string[];
  /** Two transcripts name one entry id for different entries; left unmerged. */
  conflict?: string;
}

/** JSONL files in a session directory, in name order, which is start order. */
export async function transcriptFiles(dir: string): Promise<string[]> {
  try {
    const names = await fs.readdir(/*turbopackIgnore: true*/ dir);
    return names.filter((name) => name.endsWith(".jsonl")).sort();
  } catch (err) {
    if (isNotFoundError(err)) return [];
    throw err;
  }
}

/** The session header a transcript starts with, or null when it is not one. */
export async function readTranscriptHeader(file: string): Promise<TranscriptHeader | null> {
  for await (const line of linesOf(file)) {
    if (!line.trim()) continue;
    return parseHeader(line);
  }
  return null;
}

function parseHeader(line: string): TranscriptHeader | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch (err) {
    console.error("Failed to parse a Pi transcript header:", err);
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const entry = parsed as Record<string, unknown>;
  if (entry.type !== "session" || typeof entry.id !== "string") return null;
  return entry as TranscriptHeader;
}

function startTime(header: TranscriptHeader, file: string): number {
  const parsed = typeof header.timestamp === "string" ? Date.parse(header.timestamp) : NaN;
  if (Number.isFinite(parsed)) return parsed;
  // Pi names files by their start time, so the name still orders them.
  const fromName = Date.parse(
    path
      .basename(file)
      .replace(/^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z/, "$1T$2:$3:$4.$5Z"),
  );
  return Number.isFinite(fromName) ? fromName : 0;
}

/** The transcripts in a session directory, oldest session first. */
export async function listTranscripts(dir: string): Promise<{
  transcripts: SessionTranscript[];
  unreadable: string[];
}> {
  const transcripts: SessionTranscript[] = [];
  const unreadable: string[] = [];
  for (const name of await transcriptFiles(dir)) {
    const file = path.join(/*turbopackIgnore: true*/ dir, name);
    const header = await readTranscriptHeader(file);
    if (!header) {
      console.error(`Pi transcript ${file} has no session header, leaving it alone`);
      unreadable.push(name);
      continue;
    }
    transcripts.push({ file, header, startedAt: startTime(header, file) });
  }
  transcripts.sort((a, b) => a.startedAt - b.startedAt || a.file.localeCompare(b.file));
  return { transcripts, unreadable };
}

/**
 * Bring one chat's session directory back to a shape Pi resumes.
 *
 * A header naming another directory is rewritten; several transcripts are
 * merged into the oldest one, with the merged-in files kept in
 * `pi_sessions_replaced/` beside the sessions. Running this again changes
 * nothing.
 */
export async function repairSessionDir(
  dir: string,
  options: { now?: () => number } = {},
): Promise<TranscriptDirRepair> {
  const repair: TranscriptDirRepair = { dir, cwdFixed: [], merged: [], unreadable: [] };
  const { transcripts, unreadable } = await listTranscripts(dir);
  repair.unreadable = unreadable;
  if (transcripts.length === 0) return repair;

  for (const transcript of transcripts) {
    if (transcript.header.cwd === dir) continue;
    await rewriteHeaderCwd(transcript.file, dir);
    repair.cwdFixed.push(path.basename(transcript.file));
  }
  if (transcripts.length === 1) return repair;

  const conflict = await mergeTranscripts(dir, transcripts);
  if (conflict) {
    repair.conflict = conflict;
    console.error(`Left the Pi transcripts of ${dir} unmerged: entry ${conflict} is not unique`);
    return repair;
  }
  repair.merged = transcripts.map((transcript) => path.basename(transcript.file));
  const archiveDir = await archiveTranscripts(
    dir,
    transcripts.slice(1).map((transcript) => path.basename(transcript.file)),
    options.now?.() ?? Date.now(),
  );
  if (archiveDir) repair.archiveDir = archiveDir;
  return repair;
}

/** Repair every chat session directory under the sessions volume. */
export async function repairSessionDirs(
  options: { root?: string; now?: () => number } = {},
): Promise<TranscriptDirRepair[]> {
  const root = options.root ?? sessionsRoot();
  const repairs: TranscriptDirRepair[] = [];
  for (const user of await childDirs(root)) {
    for (const chat of await childDirs(path.join(/*turbopackIgnore: true*/ root, user))) {
      const repair = await repairSessionDir(
        path.join(/*turbopackIgnore: true*/ root, user, chat),
        options,
      );
      if (
        repair.cwdFixed.length > 0 ||
        repair.merged.length > 0 ||
        repair.unreadable.length > 0 ||
        repair.conflict !== undefined
      ) {
        repairs.push(repair);
      }
    }
  }
  return repairs;
}

export function sessionsRoot(): string {
  return path.join(/*turbopackIgnore: true*/ getUploadsDir(), "pi_sessions");
}

export function archiveRoot(root = sessionsRoot()): string {
  return path.join(/*turbopackIgnore: true*/ path.dirname(root), "pi_sessions_replaced");
}

export async function childDirs(dir: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(/*turbopackIgnore: true*/ dir, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch (err) {
    if (isNotFoundError(err)) return [];
    throw err;
  }
}

/** Point a transcript's header at the directory it now sits in. */
export async function rewriteHeaderCwd(file: string, dir: string): Promise<void> {
  const header = await readTranscriptHeader(file);
  if (!header || header.cwd === dir) return;

  let offset = 0;
  const handle = await fs.open(/*turbopackIgnore: true*/ file, "r");
  const chunk = Buffer.alloc(64 * 1024);
  try {
    // Find where the header line ends, however long it is.
    while (true) {
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, offset);
      if (bytesRead === 0) break;
      const newline = chunk.subarray(0, bytesRead).indexOf(0x0a);
      if (newline !== -1) {
        offset += newline + 1;
        break;
      }
      offset += bytesRead;
    }
  } finally {
    await handle.close();
  }

  const tmp = `${file}.${process.pid}.cwd`;
  const out = createWriteStream(/*turbopackIgnore: true*/ tmp, { encoding: "utf8" });
  try {
    out.write(`${JSON.stringify({ ...header, cwd: dir })}\n`);
    if (offset > 0) {
      const rest = createReadStream(/*turbopackIgnore: true*/ file, { start: offset });
      rest.on("error", (err) => out.destroy(err));
      rest.pipe(out, { end: false });
      await once(rest, "end");
    }
    out.end();
    await once(out, "finish");
  } catch (err) {
    out.destroy();
    await fs.rm(/*turbopackIgnore: true*/ tmp, { force: true });
    console.error(`Failed to rewrite the header of ${file}:`, err);
    throw err;
  }
  await fs.rename(/*turbopackIgnore: true*/ tmp, file);
}

/** What one parsed transcript line is, for deduping across files. */
interface EntryTag {
  id: string;
  distinct: string;
}

function entryTag(value: unknown): EntryTag | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const entry = value as Record<string, unknown>;
  if (entry.type === "session" || typeof entry.id !== "string") return null;
  const type = typeof entry.type === "string" ? entry.type : "";
  const timestamp = typeof entry.timestamp === "string" ? entry.timestamp : "";
  return { id: entry.id, distinct: `${type}\u0000${timestamp}` };
}

/**
 * Find an entry id two transcripts use for different entries.
 *
 * Pi ids are 8 random hex digits, picked per file, so two sessions of one chat
 * can mint the same id. Shared ids with the same type and timestamp are one
 * entry copied by a fork and are simply written once.
 */
async function findIdConflict(transcripts: readonly SessionTranscript[]): Promise<string | null> {
  const seen = new Map<string, string>();
  for (const transcript of transcripts) {
    for await (const line of linesOf(transcript.file)) {
      if (!line.trim()) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      const tag = entryTag(parsed);
      if (!tag) continue;
      const known = seen.get(tag.id);
      if (known === undefined) {
        seen.set(tag.id, tag.distinct);
      } else if (known !== tag.distinct) {
        return tag.id;
      }
    }
  }
  return null;
}

/**
 * Append every later transcript to the oldest one, in session order.
 *
 * Each file is a session of its own, rooted at an entry with no parent, so its
 * first entry is hung under the last entry written before it. Lines that share
 * an id with one already written are skipped, which is what makes a second run
 * over the same files a no-op. Every other line is copied as it was, so a line
 * Pi itself skips comes along unchanged.
 *
 * Returns the id that stopped the merge, when two files disagree about it.
 */
export async function mergeTranscripts(
  dir: string,
  transcripts: readonly SessionTranscript[],
): Promise<string | null> {
  const [oldest, ...rest] = transcripts;
  if (!oldest) return null;

  const conflict = await findIdConflict(transcripts);
  if (conflict) return conflict;

  const tmp = path.join(/*turbopackIgnore: true*/ dir, `.merge-${process.pid}-${Date.now()}.jsonl`);
  const out = createWriteStream(/*turbopackIgnore: true*/ tmp, { encoding: "utf8" });
  const written = new Set<string>();
  let leafId: string | null = null;

  const write = async (line: string): Promise<void> => {
    if (!out.write(line)) await once(out, "drain");
  };

  try {
    for (const [index, transcript] of [oldest, ...rest].entries()) {
      let firstEntry = true;
      for await (const line of linesOf(transcript.file)) {
        if (!line.trim()) continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          await write(`${line}\n`);
          continue;
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          await write(`${line}\n`);
          continue;
        }
        const entry = parsed as Record<string, unknown>;
        if (entry.type === "session") {
          if (index === 0) await write(`${JSON.stringify({ ...entry, cwd: dir })}\n`);
          continue;
        }
        const tag = entryTag(entry);
        if (!tag) {
          await write(`${line}\n`);
          continue;
        }
        if (written.has(tag.id)) {
          firstEntry = false;
          continue;
        }
        written.add(tag.id);
        if (firstEntry && entry.parentId === null && leafId) {
          await write(`${JSON.stringify({ ...entry, parentId: leafId })}\n`);
        } else {
          await write(`${line}\n`);
        }
        firstEntry = false;
        leafId = tag.id;
      }
    }
    out.end();
    await once(out, "finish");
  } catch (err) {
    out.destroy();
    await fs.rm(/*turbopackIgnore: true*/ tmp, { force: true });
    console.error(`Failed to merge the Pi transcripts of ${dir}:`, err);
    throw err;
  }
  await fs.rename(/*turbopackIgnore: true*/ tmp, oldest.file);
  return null;
}

/**
 * Move transcripts whose entries now live in the merged file out of the way,
 * beside the sessions volume rather than deleted.
 */
export async function archiveTranscripts(
  dir: string,
  names: readonly string[],
  stamp: number,
): Promise<string | undefined> {
  if (names.length === 0) return undefined;
  const userDir = path.dirname(dir);
  const root = path.dirname(userDir);
  const archiveDir = path.join(
    /*turbopackIgnore: true*/ archiveRoot(root),
    path.basename(userDir),
    `${path.basename(dir)}-${stamp}`,
  );
  await fs.mkdir(/*turbopackIgnore: true*/ archiveDir, { recursive: true });
  let archived = false;
  for (const name of names) {
    try {
      await fs.rename(
        /*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ dir, name),
        /*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ archiveDir, name),
      );
      archived = true;
    } catch (err) {
      if (isNotFoundError(err)) continue;
      throw err;
    }
  }
  return archived ? archiveDir : undefined;
}

async function* linesOf(file: string): AsyncGenerator<string> {
  const lines = readline.createInterface({
    input: createReadStream(/*turbopackIgnore: true*/ file, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });
  try {
    for await (const line of lines) yield line;
  } finally {
    lines.close();
  }
}
