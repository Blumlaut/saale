import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  readTranscriptHeader,
  repairSessionDir,
  repairSessionDirs,
  transcriptFiles,
} from "@/lib/pi/session-transcripts";

const USER = "user-1";
const CHAT = "abc123def456";
const OLD_CHAT = "11111111-2222-3333-4444-555555555555";

let base: string;
let root: string;
let dir: string;

function header(id: string, cwd: string, timestamp: string): string {
  return JSON.stringify({ type: "session", version: 3, id, timestamp, cwd });
}

function message(id: string, parentId: string | null, text: string, timestamp: string): string {
  return JSON.stringify({
    type: "message",
    id,
    parentId,
    timestamp,
    message: { role: "user", content: [{ type: "text", text }] },
  });
}

interface Fixture {
  name: string;
  id: string;
  cwd: string;
  started: string;
  entries: string[];
}

function lines(fixture: Fixture): string {
  return `${[header(fixture.id, fixture.cwd, fixture.started), ...fixture.entries].join("\n")}\n`;
}

async function writeTarget(fixture: Fixture): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, fixture.name), lines(fixture));
}

function entryIds(content: string): string[] {
  return content
    .split("\n")
    .filter(Boolean)
    .slice(1)
    .map((line) => (JSON.parse(line) as { id: string }).id);
}

function entries(content: string): { id: string; parentId: string | null }[] {
  return content
    .split("\n")
    .filter(Boolean)
    .slice(1)
    .map((line) => JSON.parse(line) as { id: string; parentId: string | null });
}

beforeEach(async () => {
  base = await mkdtemp(path.join(tmpdir(), "saale-pi-transcripts-"));
  root = path.join(base, "pi_sessions");
  dir = path.join(root, USER, CHAT);
  await mkdir(dir, { recursive: true });
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("repairSessionDir", () => {
  it("points a transcript header at the directory it sits in", async () => {
    const name = "2026-12-11T11-49-56-079Z_01a264f0.jsonl";
    await writeTarget({
      name,
      id: "01a264f0",
      cwd: path.join(root, USER, OLD_CHAT),
      started: "2026-12-11T11:49:56.079Z",
      entries: [message("m1", null, "old chat", "2026-12-11T11:50:00.000Z")],
    });
    const before = await readFile(path.join(dir, name), "utf8");

    const repair = await repairSessionDir(dir);

    expect(repair.cwdFixed).toEqual([name]);
    expect(repair.merged).toEqual([]);
    const headerAfter = await readTranscriptHeader(path.join(dir, name));
    expect(headerAfter?.cwd).toBe(dir);
    expect(headerAfter?.id).toBe("01a264f0");
    // Everything after the header stays byte for byte.
    const after = await readFile(path.join(dir, name), "utf8");
    expect(after.slice(after.indexOf("\n"))).toBe(before.slice(before.indexOf("\n")));
  });

  it("leaves a transcript that already names its directory", async () => {
    const name = "2026-12-23T09-23-14-327Z_01a2a236.jsonl";
    await writeTarget({
      name,
      id: "01a2a236",
      cwd: dir,
      started: "2026-12-23T09:23:14.327Z",
      entries: [message("m1", null, "hello", "2026-12-23T09:23:20.000Z")],
    });
    const before = await readFile(path.join(dir, name), "utf8");

    const repair = await repairSessionDir(dir);

    expect(repair.cwdFixed).toEqual([]);
    expect(repair.merged).toEqual([]);
    expect(await readFile(path.join(dir, name), "utf8")).toBe(before);
  });

  it("merges a transcript written under the chat's new id into the old one", async () => {
    const oldName = "2026-12-11T11-49-56-079Z_01a264f0.jsonl";
    const newName = "2026-12-23T08-17-14-685Z_01a2a1f9.jsonl";
    await writeTarget({
      name: oldName,
      id: "01a264f0",
      cwd: path.join(root, USER, OLD_CHAT),
      started: "2026-12-11T11:49:56.079Z",
      entries: [
        message("m1", null, "first", "2026-12-11T11:50:00.000Z"),
        message("m2", "m1", "second", "2026-12-11T11:51:00.000Z"),
      ],
    });
    await writeTarget({
      name: newName,
      id: "01a2a1f9",
      cwd: dir,
      started: "2026-12-23T08:17:14.685Z",
      entries: [
        message("m3", null, "after the remap", "2026-12-23T08:17:20.000Z"),
        message("m4", "m3", "and its reply", "2026-12-23T08:18:20.000Z"),
      ],
    });

    const repair = await repairSessionDir(dir, { now: () => 123 });

    const archiveDir = path.join(base, "pi_sessions_replaced", USER, `${CHAT}-123`);
    expect(repair.archiveDir).toBe(archiveDir);
    expect(repair.merged).toEqual([oldName, newName]);
    expect(await transcriptFiles(dir)).toEqual([oldName]);
    expect(await readdir(archiveDir)).toEqual([newName]);

    const merged = await readFile(path.join(dir, oldName), "utf8");
    expect(entries(merged).map((entry) => entry.id)).toEqual(["m1", "m2", "m3", "m4"]);
    // The new session hangs off the old one; its own chain stays whole.
    expect(entries(merged).map((entry) => entry.parentId)).toEqual([null, "m1", "m2", "m3"]);
    expect((await readTranscriptHeader(path.join(dir, oldName)))?.cwd).toBe(dir);
  });

  it("does not write an entry twice when two transcripts share history", async () => {
    const a = "2026-12-11T11-49-56-079Z_01a264f0.jsonl";
    const b = "2026-12-23T08-17-14-685Z_01a2a1f9.jsonl";
    await writeTarget({
      name: a,
      id: "01a264f0",
      cwd: dir,
      started: "2026-12-11T11:49:56.079Z",
      entries: [
        message("m1", null, "first", "2026-12-11T11:50:00.000Z"),
        message("m2", "m1", "second", "2026-12-11T11:51:00.000Z"),
      ],
    });
    await writeTarget({
      name: b,
      id: "01a2a1f9",
      cwd: dir,
      started: "2026-12-23T08:17:14.685Z",
      entries: [
        message("m2", "m1", "second", "2026-12-11T11:51:00.000Z"),
        message("m3", "m2", "third", "2026-12-23T08:18:20.000Z"),
      ],
    });

    await repairSessionDir(dir);

    const merged = await readFile(path.join(dir, a), "utf8");
    expect(entryIds(merged)).toEqual(["m1", "m2", "m3"]);
  });

  it("orders transcripts by when their sessions started", async () => {
    const older = "z-older.jsonl";
    const newer = "a-newer.jsonl";
    await writeTarget({
      name: newer,
      id: "01a2a1f9",
      cwd: dir,
      started: "2026-12-23T08:17:14.685Z",
      entries: [message("m3", null, "later", "2026-12-23T08:17:20.000Z")],
    });
    await writeTarget({
      name: older,
      id: "01a264f0",
      cwd: dir,
      started: "2026-12-11T11:49:56.079Z",
      entries: [message("m1", null, "earlier", "2026-12-11T11:50:00.000Z")],
    });

    await repairSessionDir(dir);

    expect(await transcriptFiles(dir)).toEqual([older]);
    const merged = await readFile(path.join(dir, older), "utf8");
    expect(entryIds(merged)).toEqual(["m1", "m3"]);
    expect(entries(merged)[1]?.parentId).toBe("m1");
  });

  it("leaves a file that is not a session where it is", async () => {
    await writeFile(path.join(dir, "notes.jsonl"), '{"type":"not-a-session"}\n');

    const repair = await repairSessionDir(dir);

    expect(repair.unreadable).toEqual(["notes.jsonl"]);
    expect(await transcriptFiles(dir)).toEqual(["notes.jsonl"]);
  });

  it("leaves two transcripts unmerged when an entry id means two entries", async () => {
    const a = "2026-12-11T11-49-56-079Z_01a264f0.jsonl";
    const b = "2026-12-23T08-17-14-685Z_01a2a1f9.jsonl";
    await writeTarget({
      name: a,
      id: "01a264f0",
      cwd: dir,
      started: "2026-12-11T11:49:56.079Z",
      entries: [message("m1", null, "first", "2026-12-11T11:50:00.000Z")],
    });
    await writeTarget({
      name: b,
      id: "01a2a1f9",
      cwd: dir,
      started: "2026-12-23T08:17:14.685Z",
      entries: [message("m1", null, "other chat's message", "2026-12-23T08:18:20.000Z")],
    });

    const repair = await repairSessionDir(dir);

    expect(repair.conflict).toBe("m1");
    expect(repair.merged).toEqual([]);
    expect(await transcriptFiles(dir)).toEqual([a, b]);
    expect(await readFile(path.join(dir, b), "utf8")).toContain("other chat's message");
  });

  it("copies a line Pi cannot read along unchanged", async () => {
    const oldName = "2026-12-11T11-49-56-079Z_01a264f0.jsonl";
    const newName = "2026-12-23T08-17-14-685Z_01a2a1f9.jsonl";
    await writeTarget({
      name: oldName,
      id: "01a264f0",
      cwd: dir,
      started: "2026-12-11T11:49:56.079Z",
      entries: ['{"type":"message","id":"m1","parentId":null,"text":"cut off'],
    });
    await writeTarget({
      name: newName,
      id: "01a2a1f9",
      cwd: dir,
      started: "2026-12-23T08:17:14.685Z",
      entries: [message("m3", null, "later", "2026-12-23T08:17:20.000Z")],
    });

    await repairSessionDir(dir);

    const merged = await readFile(path.join(dir, oldName), "utf8");
    expect(merged).toContain('{"type":"message","id":"m1","parentId":null,"text":"cut off');
    expect(merged).toContain("later");
  });

  it("changes nothing on a second run", async () => {
    const oldName = "2026-12-11T11-49-56-079Z_01a264f0.jsonl";
    const newName = "2026-12-23T08-17-14-685Z_01a2a1f9.jsonl";
    await writeTarget({
      name: oldName,
      id: "01a264f0",
      cwd: path.join(root, USER, OLD_CHAT),
      started: "2026-12-11T11:49:56.079Z",
      entries: [message("m1", null, "first", "2026-12-11T11:50:00.000Z")],
    });
    await writeTarget({
      name: newName,
      id: "01a2a1f9",
      cwd: dir,
      started: "2026-12-23T08:17:14.685Z",
      entries: [message("m3", null, "later", "2026-12-23T08:17:20.000Z")],
    });

    await repairSessionDir(dir);
    const after = await readFile(path.join(dir, oldName), "utf8");
    const again = await repairSessionDir(dir);

    expect(again.cwdFixed).toEqual([]);
    expect(again.merged).toEqual([]);
    expect(await readFile(path.join(dir, oldName), "utf8")).toBe(after);
  });
});

describe("repairSessionDirs", () => {
  it("repairs every chat directory and reports only the ones it changed", async () => {
    const stale = path.join(root, USER, OLD_CHAT);
    const healthy = path.join(root, USER, "healthy12345");
    await mkdir(stale, { recursive: true });
    await mkdir(healthy, { recursive: true });
    await writeFile(
      path.join(stale, "2026-12-01T10-00-00-000Z_a.jsonl"),
      lines({
        name: "2026-12-01T10-00-00-000Z_a.jsonl",
        id: "a",
        cwd: path.join(root, USER, "elsewhere"),
        started: "2026-12-01T10:00:00.000Z",
        entries: [message("m1", null, "hi", "2026-12-01T10:00:01.000Z")],
      }),
    );
    await writeFile(
      path.join(healthy, "2026-12-01T10-00-00-000Z_b.jsonl"),
      lines({
        name: "2026-12-01T10-00-00-000Z_b.jsonl",
        id: "b",
        cwd: healthy,
        started: "2026-12-01T10:00:00.000Z",
        entries: [message("m2", null, "hi", "2026-12-01T10:00:01.000Z")],
      }),
    );

    const repairs = await repairSessionDirs({ root });

    expect(repairs.map((repair) => repair.dir)).toEqual([stale]);
    expect(
      (await readTranscriptHeader(path.join(stale, "2026-12-01T10-00-00-000Z_a.jsonl")))?.cwd,
    ).toBe(stale);
  });
});
