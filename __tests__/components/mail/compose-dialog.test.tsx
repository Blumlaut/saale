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

import { toast } from "sonner";
import { ComposeSheet } from "@/components/mail/compose-sheet";
import type { MailDraft } from "@/types/mail";

const accounts = [
  { id: "acc-1", name: "Work", email: "work@example.com", enabled: true },
  { id: "acc-2", name: "Home", email: "home@example.com", enabled: true },
];

function renderSheet(draft: MailDraft | null = null) {
  const onOpenChange = vi.fn();
  render(<ComposeSheet open onOpenChange={onOpenChange} draft={draft} />);
  return { onOpenChange };
}

/** Fill the fields ComposeSheet sends: a recipient, a subject and a body. */
function fillDraft() {
  fireEvent.change(screen.getByPlaceholderText("Name or email"), {
    target: { value: "ada@example.com, bob@example.com" },
  });
  fireEvent.change(screen.getByPlaceholderText("Email subject"), { target: { value: "Hello" } });
  fireEvent.change(screen.getByPlaceholderText("Write your message..."), {
    target: { value: "Body text" },
  });
}

describe("ComposeSheet", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFetchJson.mockImplementation(async (url: string) =>
      url.includes("/api/email/accounts")
        ? { accounts }
        : url.includes("/api/contacts/recent")
          ? { recipients: [] }
          : { contacts: [] },
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sends the draft from the account the sheet loaded", async () => {
    mockPostJson.mockResolvedValue({ sentFolder: "Sent" });
    const { onOpenChange } = renderSheet();

    await waitFor(() => expect(screen.getByPlaceholderText("Email subject")).toBeInTheDocument());
    fillDraft();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /send/i }));
    });

    expect(mockPostJson).toHaveBeenCalledWith("/api/email/accounts/acc-1/send", {
      to: ["ada@example.com", "bob@example.com"],
      cc: [],
      bcc: [],
      subject: "Hello",
      body: "Body text",
    });
    expect(toast.success).toHaveBeenCalledWith("Email sent");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("sends a reopened draft as the reply it was written as", async () => {
    mockPostJson.mockResolvedValue({ sentFolder: "Sent" });
    renderSheet({
      id: "draft-1",
      accountId: "acc-1",
      to: ["ada@example.com"],
      cc: [],
      bcc: [],
      subject: "Re: Hello",
      body: "Answering your note",
      inReplyTo: "msg-9",
    });

    await waitFor(() => expect(screen.getByPlaceholderText("Email subject")).toBeInTheDocument());
    fillDraft();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /send/i }));
    });

    expect(mockPostJson).toHaveBeenCalledWith(
      "/api/email/accounts/acc-1/send",
      expect.objectContaining({ inReplyTo: "msg-9" }),
    );
  });

  it("warns when the sent copy could not be filed, and still closes", async () => {
    mockPostJson.mockResolvedValue({ sentFolder: null });
    const { onOpenChange } = renderSheet();

    await waitFor(() => expect(screen.getByPlaceholderText("Email subject")).toBeInTheDocument());
    fillDraft();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /send/i }));
    });

    expect(toast.warning).toHaveBeenCalledWith("Email sent, but no copy could be filed in Sent");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("keeps the sheet open with the message when the send fails", async () => {
    mockPostJson.mockRejectedValue(new Error("SMTP refused the connection"));
    const { onOpenChange } = renderSheet();

    await waitFor(() => expect(screen.getByPlaceholderText("Email subject")).toBeInTheDocument());
    fillDraft();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /send/i }));
    });

    expect(screen.getByText("SMTP refused the connection")).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("stores a draft in the account's Drafts folder when asked to save", async () => {
    mockPostJson.mockResolvedValue({ draft: { id: "draft-1", folder: "Drafts" } });
    renderSheet();

    await waitFor(() => expect(screen.getByPlaceholderText("Email subject")).toBeInTheDocument());
    fillDraft();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /save draft/i }));
    });

    expect(mockPostJson).toHaveBeenCalledWith("/api/email/drafts", {
      id: null,
      accountId: "acc-1",
      to: ["ada@example.com", "bob@example.com"],
      cc: [],
      bcc: [],
      subject: "Hello",
      body: "Body text",
      inReplyTo: null,
    });
    expect(toast.success).toHaveBeenCalledWith("Draft saved");
  });

  it("stores nothing when the sheet is closed untouched", async () => {
    const { onOpenChange } = renderSheet();

    await waitFor(() => expect(screen.getByPlaceholderText("Email subject")).toBeInTheDocument());
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
    });

    expect(mockPostJson).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("keeps what was typed when the sheet is closed", async () => {
    mockPostJson.mockResolvedValue({ draft: { id: "draft-1", folder: "Drafts" } });
    const { onOpenChange } = renderSheet();

    await waitFor(() => expect(screen.getByPlaceholderText("Email subject")).toBeInTheDocument());
    fillDraft();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
    });

    expect(mockPostJson).toHaveBeenCalledWith(
      "/api/email/drafts",
      expect.objectContaining({ subject: "Hello", body: "Body text" }),
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("logs a failed account load instead of hiding it", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    mockFetchJson.mockRejectedValue(new Error("offline"));

    renderSheet();

    await waitFor(() => expect(error).toHaveBeenCalled());
    expect(mockPostJson).not.toHaveBeenCalled();
  });
});
