// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import "@testing-library/jest-dom/vitest";
import { act } from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const mockFetchJson = vi.fn();
const mockPostJson = vi.fn();
vi.mock("@/lib/http", () => ({
  fetchJson: (...args: unknown[]) => mockFetchJson(...args),
  postJson: (...args: unknown[]) => mockPostJson(...args),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));

import { ReplyForwardDialog } from "@/components/mail/reply-forward-dialog";

const accounts = [{ id: "acc-1", name: "Work", email: "work@example.com", enabled: true }];

const originalMessage = {
  id: "msg-1",
  accountId: "acc-1",
  fromName: "Ada Lovelace",
  fromEmail: "ada@example.com",
  to: '["me@example.com"]',
  subject: "Quarterly numbers",
  date: "2026-02-03T10:00:00.000Z",
  bodyPreview: "The numbers are in.",
  bodyText: "The numbers are in.",
  folder: "INBOX",
};

function renderReply() {
  const onOpenChange = vi.fn();
  const onSuccess = vi.fn();
  render(
    <ReplyForwardDialog
      open
      onOpenChange={onOpenChange}
      mode="reply"
      originalMessage={originalMessage}
      onSuccess={onSuccess}
    />,
  );
  return { onOpenChange, onSuccess };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockFetchJson.mockImplementation(async (url: string) =>
    url.includes("/api/email/accounts")
      ? { accounts }
      : url.includes("/api/contacts/recent")
        ? { recipients: [] }
        : { contacts: [] },
  );
  mockPostJson.mockResolvedValue({ draft: { id: "draft-1", folder: "Drafts" } });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ReplyForwardDialog", () => {
  it("closes a reply nobody touched without storing a draft", async () => {
    const { onOpenChange } = renderReply();

    await waitFor(() => expect(screen.getByDisplayValue("Re: Quarterly numbers")).toBeVisible());
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
    });

    expect(mockPostJson).not.toHaveBeenCalledWith("/api/email/drafts", expect.anything());
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("keeps a reply that was written into as a draft when it is closed", async () => {
    const { onSuccess } = renderReply();

    await waitFor(() => expect(screen.getByDisplayValue("Re: Quarterly numbers")).toBeVisible());
    fireEvent.change(screen.getByPlaceholderText("Write your message..."), {
      target: { value: "Looks good to me." },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
    });

    expect(mockPostJson).toHaveBeenCalledWith(
      "/api/email/drafts",
      expect.objectContaining({ subject: "Re: Quarterly numbers", inReplyTo: "msg-1" }),
    );
    expect(onSuccess).toHaveBeenCalled();
  });

  it("throws the reply away when discard is clicked", async () => {
    const { onOpenChange } = renderReply();

    await waitFor(() => expect(screen.getByDisplayValue("Re: Quarterly numbers")).toBeVisible());
    fireEvent.change(screen.getByPlaceholderText("Write your message..."), {
      target: { value: "Never mind." },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /discard/i }));
    });

    expect(mockPostJson).not.toHaveBeenCalledWith("/api/email/drafts", expect.anything());
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
