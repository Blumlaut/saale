// @vitest-environment jsdom
import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { HeightReveal } from "@/components/shared/height-reveal";

function rowsClass(): string {
  return screen.getByText("row").parentElement!.parentElement!.className;
}

describe("HeightReveal", () => {
  it("stays folded until two animation frames have passed", () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
      frames.push(callback),
    );

    render(
      <HeightReveal>
        <p>row</p>
      </HeightReveal>,
    );
    expect(rowsClass()).toContain("grid-rows-[0fr]");

    act(() => frames.shift()!(0));
    expect(rowsClass()).toContain("grid-rows-[0fr]");

    act(() => frames.shift()!(0));
    expect(rowsClass()).toContain("grid-rows-[1fr]");

    vi.unstubAllGlobals();
  });

  it("follows a controlled open without waiting for a frame", () => {
    const { rerender } = render(
      <HeightReveal open={false}>
        <p>row</p>
      </HeightReveal>,
    );
    expect(rowsClass()).toContain("grid-rows-[0fr]");

    rerender(
      <HeightReveal open>
        <p>row</p>
      </HeightReveal>,
    );
    expect(rowsClass()).toContain("grid-rows-[1fr]");
  });
});
