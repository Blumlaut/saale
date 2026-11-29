import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

vi.mock("@/lib/auth", () => ({
  requireEmailMessageOwner: vi.fn(),
}));

vi.mock("@/lib/email/imap", () => ({
  saveMessageAttachments: vi.fn(),
}));

import { requireEmailMessageOwner } from "@/lib/auth";
import { saveMessageAttachments } from "@/lib/email/imap";
import { POST } from "@/app/api/email/messages/[messageId]/attachments/route";

const mockOwner = vi.mocked(requireEmailMessageOwner);
const mockSave = vi.mocked(saveMessageAttachments);

function postRequest(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/email/messages/msg-1/attachments", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

const params = { params: Promise.resolve({ messageId: "msg-1" }) };

beforeEach(() => {
  vi.clearAllMocks();
  mockOwner.mockResolvedValue({ ok: true, message: {} as never, userId: "user-1" });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("POST /api/email/messages/:messageId/attachments", () => {
  it("writes the file the click asked for and answers with the list", async () => {
    mockSave.mockResolvedValue({
      attachments: [
        {
          filename: "invoice.pdf",
          contentType: "application/pdf",
          size: 9,
          path: "mail-attachments/msg-1/invoice.pdf",
        },
      ],
      written: ["invoice.pdf"],
    });

    const response = await POST(postRequest({ filenames: ["invoice.pdf"] }), params);
    const body = (await response.json()) as { attachments: Array<{ path: string }> };

    expect(mockSave).toHaveBeenCalledWith({
      userId: "user-1",
      messageId: "msg-1",
      filenames: ["invoice.pdf"],
    });
    expect(body.attachments[0]?.path).toBe("mail-attachments/msg-1/invoice.pdf");
  });

  it("saves everything when no names are given", async () => {
    mockSave.mockResolvedValue({ attachments: [], written: [] });

    await POST(postRequest({}), params);

    expect(mockSave).toHaveBeenCalledWith({ userId: "user-1", messageId: "msg-1" });
  });

  it("answers the auth failure without touching the mailbox", async () => {
    mockOwner.mockResolvedValue({
      ok: false,
      response: NextResponse.json({ error: "Not found" }, { status: 404 }),
    });

    const response = await POST(postRequest({}), params);

    expect(response.status).toBe(404);
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("reports a mail server that would not hand the file over", async () => {
    mockSave.mockRejectedValue(new Error("No source returned for UID 42 in INBOX"));

    const response = await POST(postRequest({}), params);

    expect(response.status).toBe(502);
    expect((await response.json()) as { error: string }).toEqual({
      error: "No source returned for UID 42 in INBOX",
    });
  });
});
