// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi } from "vitest";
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

function renderView(messages: EmailMessageDetail[], onEditDraft = vi.fn(), onSendDraft = vi.fn()) {
  render(
    <MailThreadView
      messages={messages}
      loading={false}
      allTags={[]}
      onAddTag={noop}
      onRemoveTag={noop}
      onRefresh={noop}
      onEditDraft={onEditDraft}
      onSendDraft={onSendDraft}
      sendingDraft={null}
    />,
  );
  return { onEditDraft, onSendDraft };
}

describe("MailThreadView", () => {
  it("announces the thread while its messages load", () => {
    render(
      <MailThreadView
        messages={[]}
        loading
        allTags={[]}
        onAddTag={noop}
        onRemoveTag={noop}
        onRefresh={noop}
        onEditDraft={noop}
        onSendDraft={noop}
        sendingDraft={null}
      />,
    );

    expect(screen.getByRole("status", { name: "Reading the thread" })).toBeVisible();
    expect(screen.queryByText("Loading…")).toBeNull();
  });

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

  it("sends a draft straight from the reader", () => {
    const { onSendDraft } = renderView([
      message({ folder: "INBOX/Drafts", isDraft: true, to: ["ada@example.com"] }),
    ]);

    fireEvent.click(screen.getByRole("button", { name: /^send$/i }));

    expect(onSendDraft).toHaveBeenCalledTimes(1);
    expect(onSendDraft.mock.calls[0]?.[0]).toMatchObject({ id: "msg-1" });
  });

  it("offers no send for a message that was already sent", () => {
    renderView([message({ folder: "INBOX/Sent" })]);

    expect(screen.queryByRole("button", { name: /^send$/i })).not.toBeInTheDocument();
  });

  it("offers no edit action for a message that was already sent", () => {
    renderView([message({ folder: "INBOX/Sent" })]);

    expect(screen.queryByRole("button", { name: /edit draft/i })).not.toBeInTheDocument();
  });

  describe("a message the sync stored headers for", () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("reads its body from the server when it is opened", async () => {
      const fetchMock = vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              message: {
                ...message({ id: "msg-1" }),
                bodyHtml: "<p>Der volle Text</p>",
                bodyText: "Der volle Text",
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
      );
      vi.stubGlobal("fetch", fetchMock);

      renderView([message({ bodyHtml: null, bodyText: null })]);

      expect(await screen.findByText("Der volle Text")).toBeInTheDocument();
      expect(fetchMock).toHaveBeenCalledWith("/api/email/messages/msg-1", undefined);
    });

    it("shows a skeleton while the message body is fetched", () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(() => new Promise(() => {})),
      );

      renderView([message({ bodyHtml: null, bodyText: null })]);

      expect(
        screen.getByRole("status", { name: "Reading this message from the mail server" }),
      ).toBeVisible();
    });

    it("asks for nothing when the body is already stored", () => {
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);

      renderView([message()]);

      expect(screen.getByText("Der volle Text")).toBeInTheDocument();
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});
