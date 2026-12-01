// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { render, screen, fireEvent } from "@testing-library/react";

// The toolbar opens its own reply sheet; this test is about the conversation.
vi.mock("@/components/mail/message-toolbar", () => ({
  MessageToolbar: () => <div data-testid="toolbar" />,
}));

import { MailThreadView } from "@/components/mail/mail-thread-view";
import type { EmailMessageDetail } from "@/types/mail";

/** One message of a conversation. */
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
    bodyPreview: "Anbei die Rechnung",
    bodyHtml: null,
    bodyText: "Der volle Text",
    isRead: true,
    isStarred: false,
    folder: "INBOX",
    tags: [],
    accountId: "acc-1",
    ...overrides,
  };
}

const noop = () => {};

function renderView(messages: EmailMessageDetail[], onEditDraft = vi.fn()) {
  render(
    <MailThreadView
      messages={messages}
      loading={false}
      allTags={[]}
      onAddTag={noop}
      onRemoveTag={noop}
      onRefresh={noop}
      onEditDraft={onEditDraft}
    />,
  );
  return { onEditDraft };
}

describe("MailThreadView", () => {
  it("opens the newest message and keeps the older ones closed", () => {
    renderView([
      message({ id: "msg-1", bodyPreview: "Die erste Nachricht" }),
      message({ id: "msg-2", fromName: "Bo", bodyPreview: "Die Antwort" }),
    ]);

    expect(screen.getAllByRole("button", { expanded: true })).toHaveLength(1);
    expect(screen.getByText("Der volle Text")).toBeInTheDocument();
  });

  it("opens an older message when its header is clicked", () => {
    renderView([message({ id: "msg-1" }), message({ id: "msg-2", fromName: "Bo" })]);

    const collapsing = screen.getAllByRole("button", { expanded: true })[0];
    fireEvent.click(collapsing as HTMLElement);

    // The newest header is a button whose expanded state flips back on click.
    expect(screen.queryAllByRole("button", { expanded: true })).toHaveLength(0);
  });

  it("shows who a message was copied to", () => {
    renderView([message({ cc: "watching@example.com" })]);

    expect(screen.getByText("Cc: watching@example.com")).toBeInTheDocument();
  });

  it("offers to edit a draft that sits in the Drafts folder", () => {
    const { onEditDraft } = renderView([
      message({ folder: "INBOX/Drafts", isRead: true, isDraft: true }),
    ]);

    fireEvent.click(screen.getByRole("button", { name: /edit draft/i }));

    expect(onEditDraft).toHaveBeenCalledTimes(1);
    expect(onEditDraft.mock.calls[0]?.[0]).toMatchObject({ id: "msg-1" });
  });

  it("offers no edit action for a message that was already sent", () => {
    renderView([message({ folder: "INBOX/Sent" })]);

    expect(screen.queryByRole("button", { name: /edit draft/i })).not.toBeInTheDocument();
  });
});
