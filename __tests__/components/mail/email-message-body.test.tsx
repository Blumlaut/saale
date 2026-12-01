// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import { EmailMessageBody } from "@/components/mail/email-message-body";
import type { EmailMessageDetail } from "@/types/mail";

function message(overrides: Partial<EmailMessageDetail> = {}): EmailMessageDetail {
  return {
    id: "msg-1",
    uid: "1",
    fromName: "Ada",
    fromEmail: "ada@example.com",
    to: ["me@example.com"],
    cc: null,
    subject: "Rechnung 42",
    date: "2026-02-03T10:00:00.000Z",
    bodyPreview: null,
    bodyHtml: null,
    bodyText: null,
    isRead: true,
    isStarred: false,
    folder: "INBOX",
    tags: [],
    accountId: "acc-1",
    ...overrides,
  };
}

describe("EmailMessageBody", () => {
  it("draws the html a message was sent with", () => {
    render(
      <EmailMessageBody
        message={message({ bodyHtml: '<div class="email-content"><p>Der volle Text</p></div>' })}
      />,
    );

    expect(screen.getByText("Der volle Text")).toBeInTheDocument();
  });

  it("falls back to the plain text of a message without html", () => {
    render(<EmailMessageBody message={message({ bodyText: "Nur Text" })} />);

    expect(screen.getByText("Nur Text")).toBeInTheDocument();
  });

  it("says so when a message carries nothing at all", () => {
    render(<EmailMessageBody message={message()} />);

    expect(screen.getByText("This message has nothing to show.")).toBeInTheDocument();
  });

  it("treats a body of spaces and newlines as no body", () => {
    render(<EmailMessageBody message={message({ bodyText: "   \n\t " })} />);

    expect(screen.getByText("This message has nothing to show.")).toBeInTheDocument();
  });

  it("says so when the html draws nothing", async () => {
    render(
      <EmailMessageBody message={message({ bodyHtml: '<div class="email-content"> </div>' })} />,
    );

    await waitFor(() =>
      expect(
        screen.getByText("This message arrived with nothing in it to show."),
      ).toBeInTheDocument(),
    );
  });

  it("says so when the images never load, and prints the words it has", async () => {
    const { container } = render(
      <EmailMessageBody
        message={message({
          bodyHtml: '<div class="email-content"><img src="/missing.png" alt=""></div>',
          bodyText: "What it says in words",
        })}
      />,
    );

    // jsdom fetches nothing, so the browser's word is what the reader reacts to.
    fireEvent.error(container.querySelector("img") as HTMLImageElement);

    await waitFor(() =>
      expect(screen.getByText(/The images in this message did not load/)).toBeInTheDocument(),
    );
    expect(screen.getByText("What it says in words")).toBeInTheDocument();
  });

  it("lists the files the message carries", () => {
    render(
      <EmailMessageBody
        message={message({
          bodyHtml: "<p>Anbei</p>",
          attachments: [
            { filename: "invoice.pdf", contentType: "application/pdf", size: 2048, path: null },
          ],
        })}
      />,
    );

    expect(screen.getByRole("button", { name: /invoice\.pdf/ })).toBeInTheDocument();
  });
});
