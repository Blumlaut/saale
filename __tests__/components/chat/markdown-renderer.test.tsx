// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import "@testing-library/jest-dom/vitest";
import { render, screen, fireEvent, act, waitFor } from "@testing-library/react";
import { MarkdownRenderer } from "@/components/chat/markdown-renderer";
import { MessageList } from "@/components/chat/message-list";
import type { Message } from "@/components/chat/types";

beforeAll(() => {
  // jsdom has no layout, so scrollIntoView does not exist.
  Element.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => {
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
    writable: true,
    configurable: true,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("MarkdownRenderer code blocks", () => {
  const CODE_BLOCK = "```js\nconst x = 42;\nconsole.log(x);\n```";

  it("renders fenced code as a pre with a working copy button (happy path)", async () => {
    render(<MarkdownRenderer content={CODE_BLOCK} />);

    const pre = document.querySelector("pre");
    expect(pre).not.toBeNull();
    expect(pre!.textContent).toContain("const x = 42;");

    const button = screen.getByRole("button", { name: "Copy code" });
    await act(async () => {
      fireEvent.click(button);
    });
    expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(1);
    const copied = vi.mocked(navigator.clipboard.writeText).mock.calls[0]![0]!;
    expect(copied).toContain("const x = 42;");
    expect(copied).toContain("console.log(x);");
    // check icon replaces the copy icon
    expect(document.querySelector("svg.lucide-check")).not.toBeNull();
    expect(document.querySelector("svg.lucide-copy")).toBeNull();
  });

  it("logs the error and keeps the copy icon when the clipboard rejects (edge case)", async () => {
    vi.mocked(navigator.clipboard.writeText).mockRejectedValue(new Error("Permission denied"));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    render(<MarkdownRenderer content={CODE_BLOCK} />);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    });

    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("Failed to copy code to clipboard"),
      expect.any(Error),
    );
    expect(document.querySelector("svg.lucide-check")).toBeNull();
    expect(document.querySelector("svg.lucide-copy")).not.toBeNull();
  });
});

describe("MarkdownRenderer line breaks", () => {
  const TWO_LINES = "first line\nsecond line";

  it("merges single newlines by default, as LLM markdown writes real structure", () => {
    const { container } = render(<MarkdownRenderer content={TWO_LINES} />);
    expect(container.querySelector("br")).toBeNull();
    expect((container.textContent ?? "").replace(/\s+/g, " ")).toContain("first line second line");
  });

  it("turns single newlines into breaks with hardBreaks, as typed chat input expects", () => {
    const { container } = render(<MarkdownRenderer content={TWO_LINES} hardBreaks />);
    expect(container.querySelector("br")).not.toBeNull();
  });

  it("hardBreaks still parses markdown syntax, not just line breaks", () => {
    const { container } = render(
      <MarkdownRenderer content={"**bold** word\n```js\ncode()\n```"} hardBreaks />,
    );
    expect(container.querySelector("strong")).not.toBeNull();
    expect(container.querySelector("pre")).not.toBeNull();
  });
});

describe("MarkdownRenderer math", () => {
  it("typesets a formula between single dollars (happy path)", async () => {
    render(<MarkdownRenderer content={"Euler: $e^{i\\pi} = -1$"} />);

    await waitFor(() => expect(document.querySelector(".katex")).not.toBeNull());
    expect(document.querySelector(".katex-mathml math")).not.toBeNull();
  });

  it("draws math on its own lines as a display equation", async () => {
    render(<MarkdownRenderer content={"$$\na^2 + b^2 = c^2\n$$"} />);

    await waitFor(() => expect(document.querySelector(".katex-display")).not.toBeNull());
  });

  it("draws the only formula in a paragraph as a display equation", async () => {
    const { container } = render(<MarkdownRenderer content={"$a^2 + b^2$"} />);

    await waitFor(() => expect(document.querySelector(".katex-display")).not.toBeNull());
    expect(container.querySelector("p")).not.toBeNull();
  });

  it("leaves money in prose instead of typesetting the sentence between it", async () => {
    const { container } = render(
      <MarkdownRenderer content={"It costs $5 and goes to $10 today."} />,
    );

    await waitFor(() =>
      expect(container.textContent).toContain("It costs $5 and goes to $10 today."),
    );
    expect(document.querySelector(".katex")).toBeNull();
  });

  it("leaves a price range and an escaped amount alone (edge case)", async () => {
    const { container } = render(
      <MarkdownRenderer content={"Range: $5-$10, or escape it: \\$20 and \\$30."} />,
    );

    await waitFor(() => expect(container.textContent).toContain("Range: $5-$10"));
    expect(container.textContent).toContain("escape it: $20 and $30.");
    expect(document.querySelector(".katex")).toBeNull();
  });

  it("keeps a formula that does not parse visible (edge case)", async () => {
    const { container } = render(<MarkdownRenderer content={"Broken: $\\frac{1}{2$"} />);

    await waitFor(() => expect(document.querySelector(".katex-error")).not.toBeNull());
    expect(container.textContent).toContain("\\frac{1}{2");
  });
});

describe("MarkdownRenderer alerts", () => {
  it("turns a GitHub alert quote into a titled callout (happy path)", () => {
    render(<MarkdownRenderer content={"> [!WARNING]\n> The deploy queue is stuck."} />);

    const alert = document.querySelector(".markdown-alert");
    expect(alert).not.toBeNull();
    expect(alert!.className).toContain("bg-amber-500/10");
    expect(alert!.textContent).toContain("Warning");
    expect(alert!.textContent).toContain("The deploy queue is stuck.");
    expect(alert!.textContent).not.toContain("[!WARNING]");
  });

  it("leaves no empty paragraph when the marker stands on its own line (edge case)", () => {
    render(<MarkdownRenderer content={"> [!NOTE]\n>\n> The body."} />);

    const alert = document.querySelector(".markdown-alert");
    expect(alert).not.toBeNull();
    const paragraphs = alert!.querySelectorAll(":scope > p");
    expect(paragraphs).toHaveLength(2);
    expect(paragraphs[1]!.textContent).toBe("The body.");
  });

  it("leaves an ordinary quote alone (edge case)", () => {
    render(<MarkdownRenderer content={"> just a quote"} />);

    expect(document.querySelector("blockquote")).not.toBeNull();
    expect(document.querySelector(".markdown-alert")).toBeNull();
  });
});

describe("MarkdownRenderer DOM", () => {
  it("does not paint the mdast node onto an element (edge case)", () => {
    const { container } = render(
      <MarkdownRenderer content={"# Title\n\n- item\n\n| a | b |\n| - | - |\n| 1 | 2 |"} />,
    );

    expect(container.querySelector("[node]")).toBeNull();
  });
});

describe("MarkdownRenderer HTML", () => {
  const GITHUB_BODY = [
    "<details open>",
    "<summary>Release notes</summary>",
    '<p>Sourced from <a href="https://github.com/acme/saale/releases">the release page</a>.</p>',
    "<ul><li>Retries are counted per chunk.</li></ul>",
    "</details>",
    "<script>alert('script')</script>",
    '<img src="https://example.com/a.png" alt="Diagram" onerror="alert(1)">',
  ].join("\n");

  it("renders sanitized GitHub HTML when allowHtml is set", () => {
    render(<MarkdownRenderer content={GITHUB_BODY} allowHtml />);

    const details = document.querySelector("details");
    expect(details).not.toBeNull();
    expect(details).toHaveAttribute("open");
    expect(details!.querySelector("summary")).toHaveTextContent("Release notes");
    expect(details!.querySelector("ul li")).toHaveTextContent("Retries are counted per chunk.");
    expect(screen.getByRole("link", { name: "the release page" })).toHaveAttribute(
      "href",
      "https://github.com/acme/saale/releases",
    );
    expect(document.querySelector("script")).toBeNull();
    expect(document.body.textContent).not.toContain("script");
    const image = document.querySelector("img");
    expect(image).toHaveAttribute("src", "https://example.com/a.png");
    expect(image).toHaveAttribute("alt", "Diagram");
    expect(image).not.toHaveAttribute("onerror");
  });

  it("leaves raw HTML as text without allowHtml", () => {
    render(<MarkdownRenderer content={GITHUB_BODY} />);

    expect(document.querySelector("details")).toBeNull();
    expect(document.querySelector("script")).toBeNull();
    expect(document.body.textContent).toContain("<details open>");
  });
});

describe("MarkdownRenderer links", () => {
  const RESOLUTION = (href: string) =>
    href === "q2-review.md" ? "/dashboard/coder/p/c?doc=q2-review.md" : null;

  it("keeps a resolved link in the app, and navigates on click", () => {
    const onNavigate = vi.fn();
    render(
      <MarkdownRenderer
        content="see [the Q2 review](q2-review.md)"
        resolveLinkHref={RESOLUTION}
        onNavigateLink={onNavigate}
      />,
    );
    const link = screen.getByRole("link", { name: "the Q2 review" });
    // In-app, no target=_blank, href is the in-app route.
    expect(link).toHaveAttribute("href", "/dashboard/coder/p/c?doc=q2-review.md");
    expect(link).not.toHaveAttribute("target");

    fireEvent.click(link);
    expect(onNavigate).toHaveBeenCalledWith("/dashboard/coder/p/c?doc=q2-review.md");
  });

  it("leaves an unresolved link to the browser with target=_blank", () => {
    const onNavigate = vi.fn();
    render(
      <MarkdownRenderer
        content="see [an external page](https://example.com/q2)"
        resolveLinkHref={RESOLUTION}
        onNavigateLink={onNavigate}
      />,
    );
    const link = screen.getByRole("link", { name: "an external page" });
    expect(link).toHaveAttribute("href", "https://example.com/q2");
    expect(link).toHaveAttribute("target", "_blank");

    fireEvent.click(link);
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("lets a modified click through to the browser", () => {
    const onNavigate = vi.fn();
    render(
      <MarkdownRenderer
        content="see [the Q2 review](q2-review.md)"
        resolveLinkHref={RESOLUTION}
        onNavigateLink={onNavigate}
      />,
    );
    const link = screen.getByRole("link", { name: "the Q2 review" });
    fireEvent.click(link, { metaKey: true });
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("does not resolve links at all without a resolver", () => {
    render(<MarkdownRenderer content="see [the Q2 review](q2-review.md)" />);
    const link = screen.getByRole("link", { name: "the Q2 review" });
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("href", "q2-review.md");
  });
});

describe("MessageList user messages", () => {
  function userMessage(content: string): Message[] {
    return [
      {
        id: "u1",
        role: "user",
        content,
        thinking: undefined,
        toolCalls: undefined,
        parentMessageId: undefined,
        createdAt: "2026-01-01T12:00:00.000Z",
        attachments: undefined,
      },
    ];
  }

  it("renders markdown in a user message instead of raw text (happy path)", () => {
    render(
      <MessageList
        messages={userMessage("check **this**\n\n```ts\nconst a: string = 'x';\n```")}
      />,
    );
    expect(screen.getByText("this").tagName).toBe("STRONG");
    const pre = document.querySelector("pre");
    expect(pre).not.toBeNull();
    expect(pre!.textContent).toContain("const a: string");
  });

  it("keeps plain multi-line user text on separate lines (edge case)", () => {
    render(<MessageList messages={userMessage("line one\nline two")} />);
    expect(document.querySelector("br")).not.toBeNull();
    // no code block for a message that has none
    expect(document.querySelector("pre")).toBeNull();
  });
});
