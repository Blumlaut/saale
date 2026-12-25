import { describe, it, expect } from "vitest";
import { previewToolArgs, TOOL_ARGS_PREVIEW_CHARS } from "@/lib/pi/tool-args-preview";

describe("previewToolArgs", () => {
  it("leaves arguments that fit the budget untouched", () => {
    const args = { path: "src/app.ts", command: "git status", limit: 10 };
    expect(previewToolArgs(args)).toEqual(args);
  });

  it("clips a long file body to a bounded prefix", () => {
    const body = "line of file content\n".repeat(1_000);
    const preview = previewToolArgs({ path: "big.txt", content: body });
    const content = preview.content as string;

    expect(preview.path).toBe("big.txt");
    expect(content.length).toBeLessThan(body.length);
    expect(content.startsWith(body.slice(0, 100))).toBe(true);
    expect(content.endsWith("…")).toBe(true);
    expect(JSON.stringify(preview).length).toBeLessThanOrEqual(TOOL_ARGS_PREVIEW_CHARS);
  });

  it("keeps the clipped preview stable as the body keeps growing", () => {
    const body = "x".repeat(20_000);
    const first = previewToolArgs({ path: "big.txt", content: body });
    const longer = previewToolArgs({ path: "big.txt", content: `${body}more` });
    expect(longer).toEqual(first);
  });

  it("clips strings nested inside arrays and objects", () => {
    const preview = previewToolArgs({
      path: "big.txt",
      edits: [{ oldText: "a".repeat(5_000), newText: "b".repeat(5_000) }],
    });
    const edits = preview.edits as { oldText: string; newText: string }[];
    expect(edits).toHaveLength(1);
    expect(edits[0]!.oldText.length).toBeLessThan(5_000);
    expect(edits[0]!.oldText.endsWith("…")).toBe(true);
    expect(JSON.stringify(preview).length).toBeLessThanOrEqual(TOOL_ARGS_PREVIEW_CHARS);
  });

  it("bounds a large array of primitives and extra keys", () => {
    const preview = previewToolArgs({
      values: Array.from({ length: 10_000 }, (_, index) => index),
      tail: "kept only if budget remains",
    });
    expect(Array.isArray(preview.values)).toBe(true);
    expect((preview.values as number[]).length).toBeLessThan(10_000);
    expect(JSON.stringify(preview).length).toBeLessThanOrEqual(TOOL_ARGS_PREVIEW_CHARS);
  });
});
