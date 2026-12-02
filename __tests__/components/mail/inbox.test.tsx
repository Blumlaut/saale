// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import "@testing-library/jest-dom/vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

let mockSearchParams: URLSearchParams = new URLSearchParams();

vi.mock("next/navigation", () => ({
  useSearchParams: () => mockSearchParams,
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

const mockFetchJson = vi.fn();
const mockPatchJson = vi.fn();
const mockPostJson = vi.fn();
vi.mock("@/lib/http", () => ({
  fetchJson: (...args: unknown[]) => mockFetchJson(...args),
  patchJson: (...args: unknown[]) => mockPatchJson(...args),
  postJson: (...args: unknown[]) => mockPostJson(...args),
}));

// The panes are exercised by their own tests; this one covers the shell that
// wires them together, so each is stubbed with the handles the shell passes in.
vi.mock("@/components/mail/mail-thread-list", () => ({
  MailThreadList: ({
    onSync,
    syncing,
    threads,
    onSelect,
  }: {
    onSync: () => void;
    syncing: boolean;
    threads: Array<{ key: string; subject: string }>;
    onSelect: (thread: { key: string; subject: string }) => void;
  }) => (
    <div>
      <button type="button" onClick={onSync} disabled={syncing}>
        Sync
      </button>
      {threads.map((thread) => (
        <button key={thread.key} type="button" onClick={() => onSelect(thread)}>
          {thread.subject}
        </button>
      ))}
    </div>
  ),
}));

vi.mock("@/components/mail/mail-folder-pane", () => ({
  MailFolderPane: () => <div data-testid="folder-pane" />,
}));

vi.mock("@/components/mail/email-detail-panel", () => ({
  EmailDetailPanel: ({
    messages,
    onSendDraft,
  }: {
    messages: Array<{ id: string }> | null;
    onSendDraft: (message: { id: string }) => void;
  }) => (
    <div data-testid="reading-pane">
      {messages?.length ?? 0}
      {messages?.map((message) => (
        <button key={message.id} type="button" onClick={() => onSendDraft(message)}>
          Send {message.id}
        </button>
      ))}
    </div>
  ),
}));

vi.mock("@/components/mail/email-detail-sheet", () => ({
  EmailDetailSheet: () => <div />,
}));

vi.mock("@/components/mail/compose-dialog", () => ({
  ComposeDialog: () => <div />,
}));

vi.mock("@/components/mail/reply-forward-dialog", () => ({
  ReplyForwardDialog: () => <div />,
}));

import { Inbox } from "@/components/mail/inbox";

/** A conversation as the thread list reports it. */
const thread = {
  key: "root@example.com",
  accountId: "acc-1",
  folder: "INBOX",
  subject: "Rechnung 42",
  participants: [{ name: "Ada", email: "ada@example.com" }],
  messageCount: 1,
  unreadCount: 1,
  hasAttachments: false,
  isStarred: false,
  isDraft: false,
  snippet: "Anbei die Rechnung",
  lastMessageId: "msg-1",
  lastDate: "2026-02-03T10:00:00.000Z",
  tags: [],
};

/** What the shell asks for on first paint. */
function shellResponse(url: string) {
  if (url.startsWith("/api/email/threads")) return { threads: [thread], hasMore: false };
  if (url.startsWith("/api/email/thread?")) {
    return {
      messages: [
        {
          id: "msg-1",
          uid: "1",
          fromName: "Ada",
          fromEmail: "ada@example.com",
          to: ["me@example.com"],
          subject: "Rechnung 42",
          date: "2026-02-03T10:00:00.000Z",
          bodyPreview: "Anbei die Rechnung",
          bodyHtml: null,
          bodyText: "Anbei die Rechnung",
          isRead: false,
          isStarred: false,
          folder: "INBOX",
          tags: [],
          accountId: "acc-1",
        },
      ],
    };
  }
  if (url.startsWith("/api/email/mailboxes")) return { accounts: [], unified: [], tags: [] };
  return { accounts: [], threads: [], hasMore: false };
}

beforeAll(() => {
  // jsdom has no matchMedia, which the shell's useIsMobile asks for.
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
});

describe("Inbox shell", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSearchParams = new URLSearchParams();
    mockFetchJson.mockImplementation(async (url: string) => shellResponse(url));
    mockPatchJson.mockResolvedValue({});
    mockPostJson.mockResolvedValue({ sent: true, sentFolder: "Sent" });
  });

  it("syncs only the selected account when one is in scope", async () => {
    mockSearchParams = new URLSearchParams({ accountId: "acc-1" });
    render(<Inbox onAddAccount={vi.fn()} />);

    fireEvent.click(await screen.findByRole("button", { name: "Sync" }));

    await waitFor(() => {
      expect(mockFetchJson).toHaveBeenCalledWith("/api/email/accounts/acc-1/sync", {
        method: "POST",
      });
    });
    expect(mockFetchJson).not.toHaveBeenCalledWith("/api/email/sync", { method: "POST" });
  });

  it("syncs every account when none is in scope", async () => {
    render(<Inbox onAddAccount={vi.fn()} />);

    fireEvent.click(await screen.findByRole("button", { name: "Sync" }));

    await waitFor(() => {
      expect(mockFetchJson).toHaveBeenCalledWith("/api/email/sync", { method: "POST" });
    });
  });

  it("does not fire a second sync request while a sync is running", async () => {
    let resolveSync: (() => void) | undefined;
    mockFetchJson.mockImplementation((url: string) => {
      if (url === "/api/email/sync") {
        return new Promise((resolve) => {
          resolveSync = () => resolve({ synced: true, results: [] });
        });
      }
      return Promise.resolve(shellResponse(url));
    });
    const syncCalls = () => mockFetchJson.mock.calls.filter(([url]) => url === "/api/email/sync");

    render(<Inbox onAddAccount={vi.fn()} />);
    const syncButton = await screen.findByRole("button", { name: "Sync" });

    fireEvent.click(syncButton);
    expect(syncButton).toBeDisabled();
    expect(syncCalls()).toHaveLength(1);

    // Clicking while disabled must not queue another sync
    fireEvent.click(syncButton);
    expect(syncCalls()).toHaveLength(1);

    resolveSync?.();
    await waitFor(() => expect(syncButton).toBeEnabled());
  });

  it("asks for the mailbox the URL names, across the accounts in scope", async () => {
    mockSearchParams = new URLSearchParams({ mailbox: "drafts", accountId: "acc-1" });
    render(<Inbox onAddAccount={vi.fn()} />);

    await waitFor(() => {
      const request = mockFetchJson.mock.calls
        .map(([url]) => String(url))
        .find((url) => url.startsWith("/api/email/threads"));
      expect(request).toBeDefined();
      const params = new URLSearchParams(request?.split("?")[1] ?? "");
      expect(params.get("mailbox")).toBe("drafts");
      expect(params.get("accountId")).toBe("acc-1");
      expect(params.get("offset")).toBe("0");
    });
  });

  it("reads the open conversation again once its draft is sent", async () => {
    // The draft is gone from the folder it was read in, so the next read finds
    // the conversation empty and the reader closes with the row.
    let threadReads = 0;
    mockFetchJson.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/email/thread?")) {
        threadReads += 1;
        return threadReads === 1 ? shellResponse(url) : { messages: [] };
      }
      if (url.startsWith("/api/email/threads")) return { threads: [thread], hasMore: false };
      return shellResponse(url);
    });

    render(<Inbox onAddAccount={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Rechnung 42" }));
    fireEvent.click(await screen.findByRole("button", { name: "Send msg-1" }));

    await waitFor(() => {
      expect(mockPostJson).toHaveBeenCalledWith("/api/email/drafts/msg-1/send", {});
      expect(screen.getByTestId("reading-pane")).toHaveTextContent("0");
    });
    expect(threadReads).toBe(2);
  });

  it("opens a conversation, then marks the messages the user has now seen read", async () => {
    render(<Inbox onAddAccount={vi.fn()} />);

    fireEvent.click(await screen.findByRole("button", { name: "Rechnung 42" }));

    await waitFor(() => {
      expect(mockFetchJson).toHaveBeenCalledWith(
        `/api/email/thread?mailbox=inbox&key=${encodeURIComponent(thread.key)}`,
      );
      expect(mockPatchJson).toHaveBeenCalledWith("/api/email/messages/msg-1", { isRead: true });
    });
    await waitFor(() => expect(screen.getByTestId("reading-pane")).toHaveTextContent("1"));
  });
});
