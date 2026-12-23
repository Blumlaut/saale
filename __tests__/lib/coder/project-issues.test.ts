// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A project's GitHub threads and where their triage stands.
 *
 * The GitHub client, the triage runner and the database are stubbed: what is
 * checked is whose project is read, which threads get a reading and that a
 * stored reading reaches the rail.
 */

const mocks = vi.hoisted(() => ({
  findProject: vi.fn(),
  findManyTriage: vi.fn(),
  findTriage: vi.fn(),
  startTriage: vi.fn(),
  listRepoThreads: vi.fn(),
  getRepoThread: vi.fn(),
  findPins: vi.fn(),
  upsertPin: vi.fn(),
  deletePins: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    coderProject: { findFirst: mocks.findProject },
    coderIssueTriage: { findMany: mocks.findManyTriage, findFirst: mocks.findTriage },
    coderPinnedThread: {
      findMany: mocks.findPins,
      upsert: mocks.upsertPin,
      deleteMany: mocks.deletePins,
    },
  },
}));

vi.mock("@/lib/coder/issue-triage", () => ({ startTriage: mocks.startTriage }));

vi.mock("@/lib/github/issues", () => {
  class GithubRepoError extends Error {
    constructor(
      message: string,
      readonly status: number,
    ) {
      super(message);
      this.name = "GithubRepoError";
    }
  }
  return {
    GithubRepoError,
    listRepoThreads: mocks.listRepoThreads,
    getRepoThread: mocks.getRepoThread,
  };
});

import { GithubRepoError } from "@/lib/github/issues";
import type { RepoThreadDetail, RepoThreadSummary } from "@/lib/coder/issue-types";
import { CoderProjectError } from "@/lib/coder/project-error";
import {
  loadProjectIssues,
  loadProjectThread,
  setProjectThreadPin,
  triageProjectThread,
} from "@/lib/coder/project-issues";

const USER = "user-1";
const PROJECT_ID = "project-1";
const UPDATED = "2026-01-02T00:00:00.000Z";

const PROJECT = {
  id: PROJECT_ID,
  kind: "code",
  originUrl: "git@github.com:acme/saale.git",
  triageEnabled: true,
  triageModel: "anthropic:claude-sonnet-4",
  triageTimeoutMinutes: 15,
  triageLabels: [],
};

function issue(number: number, overrides: Partial<RepoThreadSummary> = {}): RepoThreadSummary {
  return {
    number,
    kind: "issue",
    title: `Issue ${number}`,
    state: "open",
    draft: false,
    author: "ann",
    avatarUrl: null,
    labels: [],
    commentCount: 1,
    body: "Broken.",
    updatedAt: UPDATED,
    url: `https://github.com/acme/saale/issues/${number}`,
    ...overrides,
  };
}

function triageRow(number: number, overrides: Record<string, unknown> = {}) {
  return {
    kind: "issue",
    number,
    status: "done",
    result: {
      summary: "It breaks.",
      category: "bug",
      severity: "high",
      files: ["src/a.ts"],
      approach: "Guard the null.",
    },
    error: null,
    model: "anthropic:claude-sonnet-4",
    sourceUpdatedAt: new Date(UPDATED),
    updatedAt: new Date(UPDATED),
    ...overrides,
  };
}

const DETAIL: RepoThreadDetail = {
  ...issue(4),
  comments: [
    { id: "c1", author: "bob", avatarUrl: null, body: "Also on mobile.", createdAt: UPDATED },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findProject.mockResolvedValue(PROJECT);
  mocks.findManyTriage.mockResolvedValue([]);
  mocks.findTriage.mockResolvedValue(null);
  mocks.startTriage.mockResolvedValue(true);
  mocks.listRepoThreads.mockResolvedValue({ issues: [issue(4)], pullRequests: [] });
  mocks.getRepoThread.mockResolvedValue(DETAIL);
  mocks.findPins.mockResolvedValue([]);
  mocks.upsertPin.mockResolvedValue({});
  mocks.deletePins.mockResolvedValue({ count: 0 });
});

describe("loadProjectIssues", () => {
  it("reads the project by its owner and carries the stored triage", async () => {
    mocks.findManyTriage.mockResolvedValue([triageRow(4)]);

    const result = await loadProjectIssues(USER, PROJECT_ID);

    expect(mocks.findProject).toHaveBeenCalledWith({
      where: { id: PROJECT_ID, userId: USER },
      select: expect.any(Object),
    });
    expect(result?.repo).toEqual({
      owner: "acme",
      name: "saale",
      url: "https://github.com/acme/saale",
    });
    expect(result?.triage).toEqual({
      triageEnabled: true,
      triageModel: "anthropic:claude-sonnet-4",
      triageLabels: [],
    });
    expect(result?.pins).toEqual([]);
    expect(mocks.findPins).toHaveBeenCalledWith({
      where: { projectId: PROJECT_ID, project: { userId: USER } },
      orderBy: { createdAt: "desc" },
      select: { kind: true, number: true, title: true },
    });
    expect(mocks.findManyTriage).toHaveBeenCalledWith({
      where: {
        projectId: PROJECT_ID,
        project: { userId: USER },
        OR: [{ kind: "issue", number: { in: [4] } }],
      },
      select: expect.any(Object),
    });
    expect(result?.threads[0]?.triage).toMatchObject({
      status: "done",
      result: { summary: "It breaks.", severity: "high" },
    });
    expect(mocks.startTriage).not.toHaveBeenCalled();
  });

  it("starts triaging the newest open issues that have no reading", async () => {
    mocks.listRepoThreads.mockResolvedValue({
      issues: [
        issue(1, { updatedAt: "2026-01-01T00:00:00.000Z" }),
        issue(2, { updatedAt: "2026-01-02T00:00:00.000Z" }),
        issue(3, { updatedAt: "2026-01-03T00:00:00.000Z" }),
        issue(4, { updatedAt: "2026-01-04T00:00:00.000Z" }),
        issue(5, { updatedAt: "2026-01-05T00:00:00.000Z" }),
      ],
      pullRequests: [issue(9, { kind: "pr", url: "https://github.com/acme/saale/pull/9" })],
    });

    const result = await loadProjectIssues(USER, PROJECT_ID);

    expect(mocks.startTriage).toHaveBeenCalledTimes(3);
    expect(
      mocks.startTriage.mock.calls.map((call) => (call[2] as RepoThreadSummary).number),
    ).toEqual([5, 4, 3]);
    // The started readings read as in flight on this very answer.
    const byNumber = new Map(result?.threads.map((thread) => [thread.number, thread]));
    expect(byNumber.get(5)?.triage?.status).toBe("pending");
    expect(byNumber.get(2)?.triage).toBeNull();
    expect(byNumber.get(9)?.triage).toBeNull();
  });

  it("reads an issue again when it changed since its reading", async () => {
    mocks.findManyTriage.mockResolvedValue([
      triageRow(4, { sourceUpdatedAt: new Date("2026-01-01T00:00:00.000Z") }),
    ]);

    await loadProjectIssues(USER, PROJECT_ID);

    expect(mocks.startTriage).toHaveBeenCalledTimes(1);
  });

  it("auto-triages only issues carrying one of the project's labels", async () => {
    mocks.findProject.mockResolvedValue({ ...PROJECT, triageLabels: ["bug"] });
    mocks.listRepoThreads.mockResolvedValue({
      issues: [
        issue(4, { labels: ["docs"] }),
        issue(5, { labels: ["Bug"] }),
        issue(6, { labels: [] }),
      ],
      pullRequests: [],
    });

    const result = await loadProjectIssues(USER, PROJECT_ID);

    expect(
      mocks.startTriage.mock.calls.map((call) => (call[2] as RepoThreadSummary).number),
    ).toEqual([5]);
    expect(result?.threads.find((thread) => thread.number === 4)?.triage).toBeNull();
  });

  it("leaves everything alone while auto-triage is off", async () => {
    mocks.findProject.mockResolvedValue({ ...PROJECT, triageEnabled: false });

    const result = await loadProjectIssues(USER, PROJECT_ID);

    expect(mocks.startTriage).not.toHaveBeenCalled();
    expect(result?.threads[0]?.triage).toBeNull();
    expect(result?.triage.triageEnabled).toBe(false);
  });

  it("has no repo for a documents project or a remote off github.com", async () => {
    mocks.findProject.mockResolvedValue({ ...PROJECT, kind: "docs" });
    await expect(loadProjectIssues(USER, PROJECT_ID)).resolves.toMatchObject({
      repo: null,
      threads: [],
    });

    mocks.findProject.mockResolvedValue({ ...PROJECT, originUrl: "https://gitlab.com/acme/saale" });
    await expect(loadProjectIssues(USER, PROJECT_ID)).resolves.toMatchObject({
      repo: null,
      threads: [],
    });
    expect(mocks.listRepoThreads).not.toHaveBeenCalled();
  });

  it("returns GitHub's refusal as the rail's error", async () => {
    mocks.listRepoThreads.mockRejectedValue(new GithubRepoError("Not public.", 404));

    const result = await loadProjectIssues(USER, PROJECT_ID);

    expect(result).toMatchObject({ error: "Not public.", threads: [] });
    expect(result?.repo?.owner).toBe("acme");
  });

  it("answers null for a project that is not this user's", async () => {
    mocks.findProject.mockResolvedValue(null);
    await expect(loadProjectIssues(USER, PROJECT_ID)).resolves.toBeNull();
  });
});

describe("loadProjectThread", () => {
  it("returns the thread with its triage and does not read it again while current", async () => {
    mocks.findTriage.mockResolvedValue(triageRow(4));

    const result = await loadProjectThread(USER, PROJECT_ID, "issue", 4);

    expect(mocks.getRepoThread).toHaveBeenCalledWith(
      USER,
      { owner: "acme", name: "saale", url: "https://github.com/acme/saale" },
      "issue",
      4,
      {},
    );
    expect(result?.thread?.comments).toHaveLength(1);
    expect(result?.triage?.status).toBe("done");
    expect(mocks.startTriage).not.toHaveBeenCalled();
  });

  it("starts a reading for an issue with none, and reports it pending", async () => {
    const result = await loadProjectThread(USER, PROJECT_ID, "issue", 4);

    expect(mocks.startTriage).toHaveBeenCalledTimes(1);
    expect(result?.triage).toMatchObject({ status: "pending", result: null });
  });

  it("does not auto-read an issue the label filter leaves out", async () => {
    mocks.findProject.mockResolvedValue({ ...PROJECT, triageLabels: ["bug"] });
    mocks.getRepoThread.mockResolvedValue({ ...DETAIL, labels: ["docs"] });

    const result = await loadProjectThread(USER, PROJECT_ID, "issue", 4);

    expect(mocks.startTriage).not.toHaveBeenCalled();
    expect(result?.triage).toBeNull();
  });

  it("leaves a pull request alone", async () => {
    mocks.getRepoThread.mockResolvedValue({ ...DETAIL, kind: "pr" });

    const result = await loadProjectThread(USER, PROJECT_ID, "pr", 4);

    expect(mocks.startTriage).not.toHaveBeenCalled();
    expect(result?.triage).toBeNull();
  });

  it("reports a pending run that went stale as stopped, so it can be retried", async () => {
    mocks.findProject.mockResolvedValue({ ...PROJECT, triageEnabled: false });
    mocks.findTriage.mockResolvedValue(
      triageRow(4, {
        status: "pending",
        result: null,
        updatedAt: new Date(Date.now() - 20 * 60_000),
      }),
    );

    const result = await loadProjectThread(USER, PROJECT_ID, "issue", 4);

    expect(mocks.startTriage).not.toHaveBeenCalled();
    expect(result?.triage).toMatchObject({
      status: "error",
      error: "The reading stopped before it finished.",
    });
  });

  it("scopes the triage read to the owner", async () => {
    await loadProjectThread(USER, PROJECT_ID, "issue", 4);

    expect(mocks.findTriage).toHaveBeenCalledWith({
      where: { projectId: PROJECT_ID, project: { userId: USER }, kind: "issue", number: 4 },
      select: expect.any(Object),
    });
  });
});

describe("triageProjectThread", () => {
  it("reads the thread on the user's ask", async () => {
    await expect(triageProjectThread(USER, PROJECT_ID, "issue", 4)).resolves.toEqual({
      started: true,
    });
    expect(mocks.startTriage).toHaveBeenCalledTimes(1);
  });

  it("refuses to triage a pull request", async () => {
    const error = await triageProjectThread(USER, PROJECT_ID, "pr", 9).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(CoderProjectError);
    expect((error as CoderProjectError).status).toBe(400);
    expect(mocks.getRepoThread).not.toHaveBeenCalled();
  });

  it("refuses a project with no public GitHub repository", async () => {
    mocks.findProject.mockResolvedValue({ ...PROJECT, originUrl: null });

    const error = await triageProjectThread(USER, PROJECT_ID, "issue", 4).catch(
      (err: unknown) => err,
    );
    expect(error).toBeInstanceOf(GithubRepoError);
    expect((error as GithubRepoError).status).toBe(404);
  });

  it("answers null for a project that is not this user's", async () => {
    mocks.findProject.mockResolvedValue(null);
    await expect(triageProjectThread(USER, PROJECT_ID, "issue", 4)).resolves.toBeNull();
  });
});

describe("project thread pins", () => {
  const PIN = { kind: "issue", number: 4, title: "Issue 4" };

  it("pins a thread with the title GitHub gives it and returns the pins", async () => {
    mocks.findPins.mockResolvedValue([PIN]);

    await expect(setProjectThreadPin(USER, PROJECT_ID, "issue", 4, true)).resolves.toEqual([PIN]);

    expect(mocks.getRepoThread).toHaveBeenCalledWith(
      USER,
      { owner: "acme", name: "saale", url: "https://github.com/acme/saale" },
      "issue",
      4,
    );
    expect(mocks.upsertPin).toHaveBeenCalledWith({
      where: {
        projectId_kind_number: { projectId: PROJECT_ID, kind: "issue", number: 4 },
        project: { userId: USER },
      },
      create: {
        id: expect.any(String),
        projectId: PROJECT_ID,
        kind: "issue",
        number: 4,
        title: "Issue 4",
      },
      update: { title: "Issue 4" },
    });
  });

  it("unpins a thread scoped to its owner", async () => {
    await setProjectThreadPin(USER, PROJECT_ID, "pr", 9, false);

    expect(mocks.getRepoThread).not.toHaveBeenCalled();
    expect(mocks.deletePins).toHaveBeenCalledWith({
      where: { projectId: PROJECT_ID, kind: "pr", number: 9, project: { userId: USER } },
    });
  });

  it("answers null for a project that is not this user's", async () => {
    mocks.findProject.mockResolvedValue(null);
    await expect(setProjectThreadPin(USER, PROJECT_ID, "issue", 4, true)).resolves.toBeNull();
    expect(mocks.upsertPin).not.toHaveBeenCalled();
  });

  it("refuses a pin on a project with no public repository", async () => {
    mocks.findProject.mockResolvedValue({ ...PROJECT, originUrl: null });

    await expect(setProjectThreadPin(USER, PROJECT_ID, "issue", 4, true)).rejects.toThrow(
      GithubRepoError,
    );
    expect(mocks.upsertPin).not.toHaveBeenCalled();
  });
});
