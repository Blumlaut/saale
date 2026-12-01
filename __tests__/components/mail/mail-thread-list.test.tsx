// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { render, screen, fireEvent } from "@testing-library/react";

import { MailThreadList } from "@/components/mail/mail-thread-list";
import type { MailThread } from "@/types/mail";

/** A conversation, with only what a case cares about changed. */
function thread(overrides: Partial<MailThread> = {}): MailThread {
  return {
    key: "root@example.com",
    accountId: "acc-1",
    folder: "INBOX",
    subject: "Rechnung 42",
    participants: [{ name: "Ada", email: "ada@example.com" }],
    messageCount: 1,
    unreadCount: 0,
    hasAttachments: false,
    isStarred: false,
    isDraft: false,
    snippet: "Anbei die Rechnung",
    lastMessageId: "msg-1",
    lastDate: "2026-02-03T10:00:00.000Z",
    tags: [],
    ...overrides,
  };
}

function renderList(overrides: Partial<Parameters<typeof MailThreadList>[0]> = {}) {
  const handlers = {
    onSelect: vi.fn(),
    onToggleStar: vi.fn(),
    onLoadMore: vi.fn(),
    onSync: vi.fn(),
    onMarkAllRead: vi.fn(),
    onCompose: vi.fn(),
    onOpenFolders: vi.fn(),
    onSearchChange: vi.fn(),
  };
  render(
    <MailThreadList
      threads={[thread()]}
      accounts={[{ id: "acc-1", email: "one@example.com" }]}
      mailboxLabel="Inbox"
      unified={false}
      loading={false}
      loadingMore={false}
      hasMore={false}
      selectedKey={null}
      search=""
      syncing={false}
      totals={{ messages: 1, unread: 0 }}
      {...handlers}
      {...overrides}
    />,
  );
  return handlers;
}

describe("MailThreadList", () => {
  it("counts the conversation's messages and marks it unread", () => {
    renderList({
      threads: [
        thread({
          messageCount: 3,
          unreadCount: 2,
          participants: [
            { name: "Ada", email: "ada@example.com" },
            { name: "Bo", email: "bo@example.com" },
          ],
        }),
      ],
      totals: { messages: 3, unread: 2 },
    });

    expect(screen.getByTestId("thread-row")).toHaveTextContent("Ada, Bo");
    expect(screen.getByTestId("thread-row")).toHaveTextContent("Rechnung 42");
    expect(screen.getByTestId("thread-row")).toHaveTextContent("3");
    expect(screen.getByText(/2 unread/)).toBeInTheDocument();
  });

  it("names the mailbox a conversation sits in when the list gathers accounts", () => {
    renderList({
      unified: true,
      threads: [thread({ folder: "INBOX/Sent" })],
      accounts: [{ id: "acc-1", email: "one@example.com" }],
    });

    expect(screen.getByTestId("thread-row")).toHaveTextContent("one@example.com · INBOX/Sent");
  });

  it("opens a conversation when a row is clicked", () => {
    const { onSelect } = renderList();

    fireEvent.click(screen.getByTestId("thread-row"));

    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("stars a conversation without opening it", () => {
    const { onSelect, onToggleStar } = renderList();

    fireEvent.click(screen.getByRole("button", { name: "Star this conversation" }));

    expect(onToggleStar).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("says so when a search matches nothing", () => {
    renderList({ threads: [], search: "invoice" });
    expect(screen.getByText("No emails match your search")).toBeInTheDocument();
  });

  it("asks for the next page when the list has one", () => {
    const { onLoadMore } = renderList({ hasMore: true });

    fireEvent.click(screen.getByRole("button", { name: "Load more" }));

    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });
});
