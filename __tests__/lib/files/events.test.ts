// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

import {
  FILES_CHANGED_EVENT,
  broadcastFilesChangedAfterTool,
  toolWritesWorkspace,
} from "@/lib/files/events";

/**
 * A tool that writes a file tells the open views while the turn is still
 * running; one that only reads leaves them alone.
 */

describe("broadcastFilesChangedAfterTool", () => {
  it("tells every view once a writing tool is done", () => {
    const heard = vi.fn();
    window.addEventListener(FILES_CHANGED_EVENT, heard);

    for (const toolName of ["write", "edit", "bash"]) {
      broadcastFilesChangedAfterTool(toolName);
    }

    expect(heard).toHaveBeenCalledTimes(3);
    window.removeEventListener(FILES_CHANGED_EVENT, heard);
  });

  it("stays quiet for a read, a missing name and an unknown tool", () => {
    const heard = vi.fn();
    window.addEventListener(FILES_CHANGED_EVENT, heard);

    broadcastFilesChangedAfterTool("read");
    broadcastFilesChangedAfterTool("web_search");
    broadcastFilesChangedAfterTool(undefined);

    expect(heard).not.toHaveBeenCalled();
    window.removeEventListener(FILES_CHANGED_EVENT, heard);
  });
});

describe("toolWritesWorkspace", () => {
  it("names the tools that can write into the workspace", () => {
    expect(toolWritesWorkspace("write")).toBe(true);
    expect(toolWritesWorkspace("edit")).toBe(true);
    expect(toolWritesWorkspace("bash")).toBe(true);
    expect(toolWritesWorkspace("read")).toBe(false);
    expect(toolWritesWorkspace(undefined)).toBe(false);
  });
});
