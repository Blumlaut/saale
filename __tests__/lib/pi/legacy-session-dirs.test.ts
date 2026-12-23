import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockSessionFindMany = vi.fn();
const mockWorktreeFindMany = vi.fn();
const mockMessageFindMany = vi.fn();

vi.mock("@/lib/db", () => ({
  prisma: {
    chatSession: { findMany: (...args: unknown[]) => mockSessionFindMany(...args) },
    coderWorktree: { findMany: (...args: unknown[]) => mockWorktreeFindMany(...args) },
    chatMessage: { findMany: (...args: unknown[]) => mockMessageFindMany(...args) },
  },
}));

import { migrateLegacyPiSessionDirs } from "@/lib/pi/legacy-session-dirs";

const USER = "user-1";
const NEW_ID = "abc123def456";
const OLD_ID = "11111111-2222-3333-4444-555555555555";

let base: string;
let root: string;

function line(text: string, timestamp: string): string {
  return JSON.stringify({
    type: "message",
    timestamp,
    message: { role: "user", content: [{ type: "text", text }] },
  });
}

async function writeSession(user: string, id: string, lines: string[]): Promise<void> {
  const dir = path.join(root, user, id);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "session.jsonl"), `${lines.join("\n")}\n`);
}

beforeEach(async () => {
  vi.clearAllMocks();
  base = await mkdtemp(path.join(tmpdir(), "saale-pi-sessions-"));
  root = path.join(base, "pi_sessions");
  await mkdir(root, { recursive: true });
  mockSessionFindMany.mockResolvedValue([{ id: NEW_ID, userId: USER }]);
  mockWorktreeFindMany.mockResolvedValue([]);
  mockMessageFindMany.mockResolvedValue([
    {
      sessionId: NEW_ID,
      content: "Where did my chat go?",
      createdAt: new Date("2026-12-22T10:00:00.000Z"),
    },
  ]);
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("migrateLegacyPiSessionDirs", () => {
  it("moves a transcript matched by its user message", async () => {
    await writeSession(USER, OLD_ID, [line("Where did my chat go?", "2026-12-22T10:00:00.100Z")]);

    const report = await migrateLegacyPiSessionDirs({ root });

    expect(report.moved).toEqual([
      { userId: USER, oldId: OLD_ID, sessionId: NEW_ID, method: "content" },
    ]);
    const moved = await readFile(path.join(root, USER, NEW_ID, "session.jsonl"), "utf8");
    expect(moved).toContain("Where did my chat go?");
    await expect(readFile(path.join(root, USER, OLD_ID, "session.jsonl"))).rejects.toThrow();
  });

  it("matches a coder chat by its worktree slug", async () => {
    mockMessageFindMany.mockResolvedValue([]);
    mockWorktreeFindMany.mockResolvedValue([
      { sessionId: NEW_ID, path: "worktrees/saale/c-11111111" },
    ]);
    await mkdir(path.join(root, USER, OLD_ID), { recursive: true });

    const report = await migrateLegacyPiSessionDirs({ root });

    expect(report.moved).toEqual([
      { userId: USER, oldId: OLD_ID, sessionId: NEW_ID, method: "worktree" },
    ]);
  });

  it("keeps a transcript already written under the new id", async () => {
    await writeSession(USER, OLD_ID, [line("Where did my chat go?", "2026-12-22T10:00:00.100Z")]);
    await writeSession(USER, NEW_ID, [line("hello after deploy", "2026-12-23T09:00:00.000Z")]);

    const report = await migrateLegacyPiSessionDirs({ root, now: () => 123 });

    const archived = path.join(base, "pi_sessions_replaced", USER, `${NEW_ID}-123`);
    expect(report.moved[0]?.replacedTranscript).toBe(archived);
    expect(await readFile(path.join(archived, "session.jsonl"), "utf8")).toContain(
      "hello after deploy",
    );
    expect(await readFile(path.join(root, USER, NEW_ID, "session.jsonl"), "utf8")).toContain(
      "Where did my chat go?",
    );
  });

  it("uses the saved time to tell duplicate chats apart", async () => {
    mockSessionFindMany.mockResolvedValue([
      { id: NEW_ID, userId: USER },
      { id: "zzz999yyy888", userId: USER },
    ]);
    mockMessageFindMany.mockResolvedValue([
      {
        sessionId: "zzz999yyy888",
        content: "same prompt",
        createdAt: new Date("2026-12-22T11:00:00.000Z"),
      },
      {
        sessionId: NEW_ID,
        content: "same prompt",
        createdAt: new Date("2026-12-22T10:00:00.000Z"),
      },
    ]);
    await writeSession(USER, OLD_ID, [line("same prompt", "2026-12-22T10:00:00.200Z")]);

    const report = await migrateLegacyPiSessionDirs({ root });

    expect(report.moved[0]?.sessionId).toBe(NEW_ID);
  });

  it("leaves a directory that matches two chats equally", async () => {
    mockSessionFindMany.mockResolvedValue([
      { id: NEW_ID, userId: USER },
      { id: "zzz999yyy888", userId: USER },
    ]);
    mockMessageFindMany.mockResolvedValue([
      {
        sessionId: NEW_ID,
        content: "same prompt",
        createdAt: new Date("2026-12-22T10:00:00.000Z"),
      },
      {
        sessionId: "zzz999yyy888",
        content: "same prompt",
        createdAt: new Date("2026-12-22T10:00:00.000Z"),
      },
    ]);
    await writeSession(USER, OLD_ID, [line("same prompt", "2026-12-22T10:00:00.200Z")]);

    const report = await migrateLegacyPiSessionDirs({ root });

    expect(report.moved).toEqual([]);
    expect(report.ambiguous).toHaveLength(1);
    expect(await readFile(path.join(root, USER, OLD_ID, "session.jsonl"), "utf8")).toContain(
      "same prompt",
    );
  });

  it("does nothing on a second run", async () => {
    await writeSession(USER, OLD_ID, [line("Where did my chat go?", "2026-12-22T10:00:00.100Z")]);

    await migrateLegacyPiSessionDirs({ root });
    vi.clearAllMocks();
    mockSessionFindMany.mockResolvedValue([{ id: NEW_ID, userId: USER }]);
    mockWorktreeFindMany.mockResolvedValue([]);
    mockMessageFindMany.mockResolvedValue([]);

    expect((await migrateLegacyPiSessionDirs({ root })).moved).toEqual([]);
  });
});
