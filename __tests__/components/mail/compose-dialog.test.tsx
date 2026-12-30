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
import { ComposeDialog } from "@/components/mail/compose-dialog";
import type { MailDraft } from "@/types/mail";

const accounts = [
  { id: "acc-1", name: "Work", email: "work@example.com", enabled: true },
  { id: "acc-2", name: "Home", email: "home@example.com", enabled: true },
];

function renderDialog(draft: MailDraft | null = null) {
  const onOpenChange = vi.fn();
  render(<ComposeDialog open onOpenChange={onOpenChange} draft={draft} />);
  return { onOpenChange };
}

/** Fill the fields ComposeDialog sends: a recipient, a subject and a body. */
function fillDraft() {
  fireEvent.change(screen.getByPlaceholderText("Name or email"), {
    target: { value: "ada@example.com, bob@example.com" },
  });
  fireEvent.change(screen.getByPlaceholderText("Email subject"), { target: { value: "Hello" } });
  fireEvent.change(screen.getByPlaceholderText("Write your message..."), {
    target: { value: "Body text" },
  });
}

describe("ComposeDialog", () => {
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
    const { onOpenChange } = renderDialog();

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
    renderDialog({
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
    const { onOpenChange } = renderDialog();

    await waitFor(() => expect(screen.getByPlaceholderText("Email subject")).toBeInTheDocument());
    fillDraft();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /send/i }));
    });

    expect(toast.warning).toHaveBeenCalledWith("Email sent. The copy could not be saved in Sent.");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("keeps the sheet open with the message when the send fails", async () => {
    mockPostJson.mockRejectedValue(new Error("SMTP refused the connection"));
    const { onOpenChange } = renderDialog();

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
    renderDialog();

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
    const { onOpenChange } = renderDialog();

    await waitFor(() => expect(screen.getByPlaceholderText("Email subject")).toBeInTheDocument());
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
    });

    expect(mockPostJson).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("keeps what was typed when the sheet is closed", async () => {
    mockPostJson.mockResolvedValue({ draft: { id: "draft-1", folder: "Drafts" } });
    const { onOpenChange } = renderDialog();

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

  it("keeps the window open when the draft cannot be stored", async () => {
    mockPostJson.mockRejectedValue(new Error("The drafts folder refused the copy"));
    const { onOpenChange } = renderDialog();

    await waitFor(() => expect(screen.getByPlaceholderText("Email subject")).toBeInTheDocument());
    fillDraft();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
    });

    // Closing again would lose the letter, so the error stays where it can be read.
    expect(screen.getByText("The drafts folder refused the copy")).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByPlaceholderText("Email subject")).toHaveValue("Hello");
  });

  it("writes the letter with the model, into the body field", async () => {
    // The route streams SSE: a growing text, then what it settled on.
    const fetchMock = vi.fn(
      async (_url: string, _init: { body?: string } = {}) =>
        new Response(
          new ReadableStream({
            start(controller) {
              const encoder = new TextEncoder();
              controller.enqueue(encoder.encode('data: {"text":"Hallo Ada"}\n\n'));
              controller.enqueue(
                encoder.encode('event: done\ndata: {"text":"Hallo Ada, bis Dienstag"}\n\n'),
              );
              controller.close();
            },
          }),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    renderDialog();
    await waitFor(() => expect(screen.getByPlaceholderText("Email subject")).toBeInTheDocument());
    fireEvent.change(screen.getByPlaceholderText("Email subject"), { target: { value: "Termin" } });
    fireEvent.click(screen.getByRole("button", { name: /draft with ai/i }));

    await waitFor(() =>
      expect(screen.getByPlaceholderText("Write your message...")).toHaveValue(
        "Hallo Ada, bis Dienstag",
      ),
    );
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toMatchObject({
      mode: "compose",
      subject: "Termin",
    });

    vi.unstubAllGlobals();
  });

  it("logs a failed account load instead of hiding it", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    mockFetchJson.mockRejectedValue(new Error("offline"));

    renderDialog();

    await waitFor(() => expect(error).toHaveBeenCalled());
    expect(mockPostJson).not.toHaveBeenCalled();
  });
});
