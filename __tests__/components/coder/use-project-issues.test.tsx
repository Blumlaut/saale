// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ fetchJson: vi.fn(), putJson: vi.fn() }));

vi.mock("@/lib/http", () => ({
  fetchJson: mocks.fetchJson,
  putJson: mocks.putJson,
}));

import {
  PROJECT_ISSUES_CHANGED_EVENT,
  setThreadPin,
  useProjectIssues,
} from "@/components/coder/use-project-issues";
import type { ProjectIssuesList } from "@/lib/coder/issue-types";

const EMPTY: ProjectIssuesList = {
  repo: null,
  threads: [],
  pins: [],
  triage: { triageEnabled: false, triageModel: null, triageLabels: [] },
  error: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.fetchJson.mockResolvedValue(EMPTY);
  mocks.putJson.mockResolvedValue({ pins: [] });
});

afterEach(() => {
  cleanup();
});

describe("project issue views", () => {
  it("re-reads the list when its project's pins change", async () => {
    const { unmount } = renderHook(() => useProjectIssues("project-1"));
    await waitFor(() => expect(mocks.fetchJson).toHaveBeenCalledTimes(1));

    act(() => {
      window.dispatchEvent(
        new CustomEvent(PROJECT_ISSUES_CHANGED_EVENT, { detail: { projectId: "project-2" } }),
      );
    });
    expect(mocks.fetchJson).toHaveBeenCalledTimes(1);

    act(() => {
      window.dispatchEvent(
        new CustomEvent(PROJECT_ISSUES_CHANGED_EVENT, { detail: { projectId: "project-1" } }),
      );
    });
    await waitFor(() => expect(mocks.fetchJson).toHaveBeenCalledTimes(2));
    unmount();
  });

  it("broadcasts a pin write for the other views", async () => {
    const seen: string[] = [];
    const listener = (event: Event) => {
      seen.push((event as CustomEvent<{ projectId: string }>).detail.projectId);
    };
    window.addEventListener(PROJECT_ISSUES_CHANGED_EVENT, listener);

    await setThreadPin("project-1", "issue", 4, true);

    expect(mocks.putJson).toHaveBeenCalledWith("/api/coder/projects/project-1/issues/4/pin", {
      kind: "issue",
      pinned: true,
    });
    expect(seen).toEqual(["project-1"]);
    window.removeEventListener(PROJECT_ISSUES_CHANGED_EVENT, listener);
  });

  it("keeps the newest answer when two reads overlap", async () => {
    let finishOld: (value: ProjectIssuesList) => void = () => {};
    let finishNew: (value: ProjectIssuesList) => void = () => {};
    mocks.fetchJson
      .mockReturnValueOnce(new Promise<ProjectIssuesList>((resolve) => (finishOld = resolve)))
      .mockReturnValueOnce(new Promise<ProjectIssuesList>((resolve) => (finishNew = resolve)));

    const { result } = renderHook(() => useProjectIssues("project-1"));
    await waitFor(() => expect(mocks.fetchJson).toHaveBeenCalledTimes(1));

    act(() => {
      window.dispatchEvent(
        new CustomEvent(PROJECT_ISSUES_CHANGED_EVENT, { detail: { projectId: "project-1" } }),
      );
    });
    await waitFor(() => expect(mocks.fetchJson).toHaveBeenCalledTimes(2));

    const newer: ProjectIssuesList = { ...EMPTY, error: null, pins: [] };
    await act(async () => {
      finishNew(newer);
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.data).toEqual(newer));

    await act(async () => {
      finishOld({ ...EMPTY, error: "stale" });
      await Promise.resolve();
    });
    expect(result.current.data).toEqual(newer);
    expect(result.current.error).toBeNull();
  });
});
