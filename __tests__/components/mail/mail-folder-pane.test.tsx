// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import "@testing-library/jest-dom/vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { buildUnified, nestFolders } from "@/lib/email/mailbox-tree";
import { MailFolderPane, type MailFolderPaneProps } from "@/components/mail/mail-folder-pane";
import type { MailAccountMailboxes, MailboxesResponse } from "@/types/mail";

const workAccount: MailAccountMailboxes = {
  id: "acc-work",
  email: "work@example.com",
  lastSyncedAt: "2026-02-01T09:00:00.000Z",
  lastSyncError: null,
  special: {
    inbox: "INBOX",
    drafts: "Drafts",
    sent: "Sent",
    archive: null,
    junk: null,
    trash: "Trash",
  },
  folders: nestFolders([
    { path: "INBOX", total: 12, unread: 3 },
    { path: "INBOX/Steuer", total: 40, unread: 35 },
    { path: "INBOX/Steuer/2025", total: 9, unread: 2 },
    { path: "Drafts", total: 4, unread: 0 },
    { path: "Sent", total: 100, unread: 0 },
    { path: "Trash", total: 8, unread: 0 },
  ]),
  total: 173,
  unread: 40,
};

const personalAccount: MailAccountMailboxes = {
  id: "acc-personal",
  email: "personal@fastmail.com",
  lastSyncedAt: null,
  lastSyncError: "Connection error: Authenticate failed",
  special: {
    inbox: "INBOX",
    drafts: null,
    sent: "Sent",
    archive: "Archive",
    junk: null,
    trash: null,
  },
  folders: nestFolders([
    { path: "INBOX", total: 5, unread: 1 },
    { path: "Archive", total: 2, unread: 0 },
    { path: "Sent", total: 20, unread: 0 },
  ]),
  total: 27,
  unread: 1,
};

const accounts = [workAccount, personalAccount];

const mailboxes: MailboxesResponse = {
  accounts,
  unified: buildUnified(accounts),
  tags: [
    { name: "invoice", count: 4 },
    { name: "travel", count: 2 },
  ],
};

function renderPane(initial: Partial<MailFolderPaneProps> = {}) {
  const onSelect = vi.fn();
  const onTagFilterChange = vi.fn();

  const element = (overrides: Partial<MailFolderPaneProps> = {}) => (
    <MailFolderPane
      mailboxes={mailboxes}
      selection={{ kind: "unified", role: "inbox" }}
      onSelect={onSelect}
      tagFilter={null}
      onTagFilterChange={onTagFilterChange}
      loading={false}
      syncing={false}
      onSync={vi.fn()}
      onCompose={vi.fn()}
      onAddAccount={vi.fn()}
      {...initial}
      {...overrides}
    />
  );

  const view = render(element());
  return {
    ...view,
    onSelect,
    onTagFilterChange,
    show: (o: Partial<MailFolderPaneProps> = {}) => view.rerender(element(o)),
  };
}

function region(name: string) {
  return screen.getByRole("region", { name });
}

describe("MailFolderPane", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("lists the unified roles with their unread and total counts", () => {
    renderPane();

    const unified = region("Unified folders");
    const inbox = within(unified).getByRole("button", { name: /^Inbox/ });
    // 4 unread across both accounts, 17 messages in all.
    expect(within(inbox).getByText("4").className).toContain("font-semibold");
    expect(within(inbox).getByText("17").className).toContain("text-muted-foreground");

    // A role with nothing unread shows its total without a zero.
    const sent = within(unified).getByRole("button", { name: /^Sent/ });
    expect(within(sent).queryByText("0")).toBeNull();
    expect(within(sent).getByText("120")).toBeInTheDocument();

    expect(within(unified).getByRole("button", { name: /^Drafts/ })).toBeInTheDocument();
    expect(within(unified).queryByRole("button", { name: /^Junk/ })).toBeNull();
  });

  it("selects a unified role", () => {
    const { onSelect } = renderPane();

    fireEvent.click(within(region("Unified folders")).getByRole("button", { name: /^Sent/ }));

    expect(onSelect).toHaveBeenCalledWith({ kind: "unified", role: "sent" });
  });

  it("expands an account and selects a folder in it", () => {
    const { onSelect } = renderPane();

    // Two accounts start folded; only the one holding the current folder opens.
    // Folded children stay mounted inside a zero-height wrapper.
    // The account wrapper is the outermost HeightReveal, and it starts folded.
    let outermost: Element | null = null;
    for (
      let node = screen.getByRole("button", { name: /^Steuer/ }).parentElement;
      node;
      node = node.parentElement
    ) {
      if (node.getAttribute("data-slot") === "height-reveal") outermost = node;
    }
    expect(outermost).toHaveClass("grid-rows-[0fr]");

    fireEvent.click(screen.getByRole("button", { name: "work@example.com" }));

    const tree = region("work@example.com");
    fireEvent.click(within(tree).getByRole("button", { name: /^Steuer/ }));

    expect(onSelect).toHaveBeenCalledWith({
      kind: "folder",
      accountId: "acc-work",
      path: "INBOX/Steuer",
    });

    // The selected folder renders nested under its parent at the user's depth.
    expect(within(tree).getByRole("button", { name: /^2025/ })).toBeInTheDocument();
  });

  it("folds a folder's children from its chevron without changing the selection", () => {
    const { onSelect } = renderPane();
    fireEvent.click(screen.getByRole("button", { name: "work@example.com" }));

    const tree = region("work@example.com");
    fireEvent.click(within(tree).getByRole("button", { name: "Collapse Inbox" }));

    expect(
      within(tree)
        .getByRole("button", { name: /^Steuer/ })
        .closest('[data-slot="height-reveal"]'),
    ).toHaveClass("grid-rows-[0fr]");
    expect(within(tree).getByRole("button", { name: "Expand Inbox" })).toBeInTheDocument();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("filters by tag, then clears the filter", () => {
    const { onTagFilterChange, show } = renderPane();

    const tags = region("Tags");
    fireEvent.click(within(tags).getByRole("button", { name: /^invoice/ }));
    expect(onTagFilterChange).toHaveBeenLastCalledWith("invoice");

    show({ tagFilter: "invoice" });
    const active = within(region("Tags")).getByRole("button", { name: /^invoice/ });
    expect(active).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(onTagFilterChange).toHaveBeenLastCalledWith(null);

    // The active tag is a toggle of its own.
    fireEvent.click(active);
    expect(onTagFilterChange).toHaveBeenLastCalledWith(null);
  });
});
