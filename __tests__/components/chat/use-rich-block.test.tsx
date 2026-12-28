// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { useRichBlock, type RichBlockDraw } from "@/components/chat/use-rich-block";

/**
 * Both rich fences share this lifecycle: draw into the container, fall back
 * when the draw rejects, and drop what was drawn on the way out.
 */

function Harness({ source, draw }: { source: string; draw: RichBlockDraw }) {
  const { containerRef, failed } = useRichBlock(source, "Test block", draw);

  return failed ? <p>failed</p> : <div ref={containerRef} data-testid="target" />;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useRichBlock", () => {
  it("draws the source into the container and runs its cleanup on unmount", async () => {
    const cleanup = vi.fn();
    const draw = vi.fn<RichBlockDraw>(async (element, { source }) => {
      element.textContent = `drawn ${source}`;
      return cleanup;
    });

    const { unmount } = render(<Harness source="one" draw={draw} />);

    await waitFor(() => expect(screen.getByTestId("target")).toHaveTextContent("drawn one"));
    expect(draw.mock.calls[0]?.[1].source).toBe("one");

    unmount();
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it("falls back on a failed source and draws the next one", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const draw = vi.fn<RichBlockDraw>(async (_element, { source }) => {
      if (source === "bad") throw new Error("nope");
    });

    const { rerender } = render(<Harness source="bad" draw={draw} />);

    await waitFor(() => expect(screen.getByText("failed")).toBeInTheDocument());
    expect(error).toHaveBeenCalledWith("Failed to render a Test block:", expect.any(Error));

    rerender(<Harness source="good" draw={draw} />);

    await waitFor(() => expect(screen.getByTestId("target")).toBeInTheDocument());
    expect(draw).toHaveBeenCalledTimes(2);
  });
});
