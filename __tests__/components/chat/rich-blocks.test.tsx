// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import "@testing-library/jest-dom/vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { MarkdownRenderer, StreamingMarkdown } from "@/components/chat/markdown-renderer";

/**
 * Rich fences. The chart and diagram libraries want a laid-out page, which
 * jsdom does not have, so both are mocked and the tests check what the message
 * hands them and what ends up in the flow.
 */

const vega = vi.hoisted(() => ({ embed: vi.fn() }));
const mermaid = vi.hoisted(() => ({
  initialize: vi.fn(),
  parse: vi.fn(),
  render: vi.fn(),
}));

vi.mock("vega-embed", () => ({ default: vega.embed }));
vi.mock("mermaid", () => ({ default: mermaid }));

const DIAGRAM_SVG = '<svg data-testid="mermaid-svg" viewBox="0 0 640 480"></svg>';

beforeEach(() => {
  vi.clearAllMocks();
  // A drawn chart leaves an svg with marks in the container; an embed that
  // resolves empty is a failed draw, so the mock draws one by default.
  vega.embed.mockImplementation(async (element: HTMLElement) => {
    element.innerHTML = '<svg><text>42</text><rect width="10" height="10" /></svg>';
    return { finalize: vi.fn() };
  });
  mermaid.parse.mockResolvedValue({ diagramType: "flowchart" });
  mermaid.render.mockResolvedValue({ svg: DIAGRAM_SVG });
});

afterEach(() => {
  vi.restoreAllMocks();
});

function fence(language: string, source: string): string {
  return ["```" + language, source, "```"].join("\n");
}

/** What the chart handed `vega-embed` to draw. */
function drawnSpec(): Record<string, unknown> {
  return vega.embed.mock.calls[0]?.[1] as Record<string, unknown>;
}

/** The options it drew it with. */
function drawOptions(): Record<string, unknown> {
  return vega.embed.mock.calls[0]?.[2] as Record<string, unknown>;
}

const BAR_SPEC = JSON.stringify({
  mark: "bar",
  height: 900,
  data: { values: [{ a: 1 }] },
  encoding: { x: { field: "a", type: "ordinal" } },
});

describe("vega-lite fences", () => {
  it("draws the chart in place of the code block", async () => {
    render(<MarkdownRenderer content={fence("vega-lite", BAR_SPEC)} />);

    await waitFor(() => expect(vega.embed).toHaveBeenCalledTimes(1));

    expect(document.querySelector('[data-rich-block="vega-lite"]')).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Copy code" })).toBeNull();
  });

  it("fits the chart to the message and paints it with the console's tokens", async () => {
    render(<MarkdownRenderer content={fence("vega-lite", BAR_SPEC)} />);
    await waitFor(() => expect(vega.embed).toHaveBeenCalledTimes(1));

    const spec = drawnSpec();
    expect(spec.mark).toBe("bar");
    expect(spec.width).toBe("container");
    // the spec's 900 is clamped to the tallest chart a message holds
    expect(spec.height).toBe(420);
    expect(spec.autosize).toEqual({ type: "fit", contains: "padding" });

    const options = drawOptions();
    expect(options.mode).toBe("vega-lite");
    expect(options.actions).toBe(false);
    expect(options.renderer).toBe("svg");
    // Vega builds its expressions with `Function`, which the app's CSP refuses.
    expect(options.ast).toBe(true);
    expect(options.expr).toHaveProperty("operator");

    const config = options.config as Record<string, unknown>;
    expect(config.background).toBe("transparent");
    expect(config.range).toEqual({ category: expect.any(Array) });
    expect((config.range as { category: unknown[] }).category).toHaveLength(5);
    // A mark with no `color` encoding would take vega's own blue, which is
    // invisible on the dark bubble.
    expect(config.mark).toEqual({ color: (config.range as { category: unknown[] }).category[0] });
  });

  it("falls back to the code block when the fence is not JSON", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    render(<MarkdownRenderer content={fence("vega-lite", "{ not json }")} />);

    expect(document.querySelector("pre")?.textContent).toContain("{ not json }");
    expect(screen.getByRole("button", { name: "Copy code" })).toBeInTheDocument();
    expect(document.querySelector('[data-rich-block="vega-lite"]')).toBeNull();
    expect(vega.embed).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("Failed to parse a Vega-Lite fence as JSON"),
      expect.any(Error),
    );
  });

  it("falls back when the spec fetches its data from a url", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const spec = JSON.stringify({ mark: "bar", data: { url: "https://example.com/data.csv" } });
    render(<MarkdownRenderer content={fence("vega-lite", spec)} />);

    expect(screen.getByRole("button", { name: "Copy code" })).toBeInTheDocument();
    expect(document.querySelector('[data-rich-block="vega-lite"]')).toBeNull();
    expect(vega.embed).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("data comes from a url"),
      expect.anything(),
    );
  });

  it("refuses a spec past the size cap", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const spec = JSON.stringify({ mark: "bar", data: { values: [{ a: "x".repeat(70_000) }] } });
    render(<MarkdownRenderer content={fence("vega-lite", spec)} />);

    expect(document.querySelector('[data-rich-block="vega-lite"]')).toBeNull();
    expect(vega.embed).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("over the 65536 cap"));
  });

  it("falls back when an encoding names a field the rows do not have", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const spec = JSON.stringify({
      mark: "bar",
      data: { values: [{ ticker: "AAPL", w: 7.73 }] },
      encoding: {
        y: { field: "ticker", type: "nominal" },
        x: { field: "weight", type: "quantitative" },
      },
    });
    render(<MarkdownRenderer content={fence("vega-lite", spec)} />);

    expect(document.querySelector('[data-rich-block="vega-lite"]')).toBeNull();
    expect(vega.embed).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("names fields the rows do not have: weight"),
    );
  });

  it("draws a field the marks build themselves", async () => {
    const spec = JSON.stringify({
      transform: [{ calculate: "datum.a * 2", as: "doubled" }],
      mark: "bar",
      data: { values: [{ a: 1 }] },
      encoding: { x: { field: "doubled", type: "quantitative" } },
    });
    render(<MarkdownRenderer content={fence("vega-lite", spec)} />);

    await waitFor(() => expect(vega.embed).toHaveBeenCalledTimes(1));
    expect(document.querySelector('[data-rich-block="vega-lite"]')).not.toBeNull();
  });

  it("falls back when vega resolves with an empty svg", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    // Vega logs a bad axis format and resolves empty instead of rejecting.
    vega.embed.mockResolvedValue({ finalize: vi.fn() });
    render(<MarkdownRenderer content={fence("vega-lite", BAR_SPEC)} />);

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Copy code" })).toBeInTheDocument(),
    );
    expect(document.querySelector('[data-rich-block="vega-lite"]')).toBeNull();
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("drew an empty svg"),
      expect.anything(),
    );
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("Failed to render a Vega-Lite chart"),
      expect.any(Error),
    );
  });

  it("falls back when vega refuses the spec", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vega.embed.mockRejectedValue(new Error("Unrecognized function: nonsense"));
    render(<MarkdownRenderer content={fence("vega-lite", BAR_SPEC)} />);

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Copy code" })).toBeInTheDocument(),
    );

    expect(document.querySelector('[data-rich-block="vega-lite"]')).toBeNull();
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("Failed to render a Vega-Lite chart"),
      expect.any(Error),
    );
  });
});

describe("mermaid fences", () => {
  it("draws the diagram in place of the code block", async () => {
    render(<MarkdownRenderer content={fence("mermaid", "graph TD;\n  a-->b;")} />);

    await waitFor(() =>
      expect(document.querySelector('[data-testid="mermaid-svg"]')).not.toBeNull(),
    );

    const box = document.querySelector('[data-rich-block="mermaid"]');
    expect(box?.className).toContain("overflow-x-auto");
    expect(screen.queryByRole("button", { name: "Copy code" })).toBeNull();

    expect(mermaid.initialize).toHaveBeenCalledWith(
      expect.objectContaining({ startOnLoad: false, securityLevel: "strict", theme: "base" }),
    );
    // Mermaid 13 ignores `look` and warns on every render when it is set.
    expect(mermaid.initialize.mock.calls[0]?.[0]).not.toHaveProperty("look");
    expect(String(mermaid.parse.mock.calls[0]?.[0])).toContain("a-->b;");
    expect(mermaid.render).toHaveBeenCalledTimes(1);
  });

  it("falls back to the code block when mermaid cannot parse the source", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mermaid.parse.mockRejectedValue(new Error("Parse error on line 1"));
    render(<MarkdownRenderer content={fence("mermaid", "not a diagram")} />);

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Copy code" })).toBeInTheDocument(),
    );

    expect(document.querySelector('[data-rich-block="mermaid"]')).toBeNull();
    expect(mermaid.render).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("Failed to render a Mermaid diagram"),
      expect.any(Error),
    );
  });
});

describe("streaming fences", () => {
  it("draws nothing for a fence that is still arriving", async () => {
    const arriving = '```vega-lite\n{"mark": "bar", "data": {"values": [{"a": 1}]}';
    render(<StreamingMarkdown content={arriving} />);

    await waitFor(() => expect(document.querySelector("pre")).not.toBeNull());
    expect(document.querySelector('[data-rich-block="vega-lite"]')).toBeNull();
    expect(vega.embed).not.toHaveBeenCalled();
  });

  it("draws a finished fence above the block still being written", async () => {
    render(<StreamingMarkdown content={`${fence("vega-lite", BAR_SPEC)}\n\nand here is why`} />);

    await waitFor(() => expect(vega.embed).toHaveBeenCalledTimes(1));
    expect(document.querySelector('[data-rich-block="vega-lite"]')).not.toBeNull();
    expect(screen.getByText("and here is why")).toBeInTheDocument();
  });
});
