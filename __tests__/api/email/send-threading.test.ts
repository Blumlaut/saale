import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth", () => ({
  requireAccountOwner: vi.fn(),
  sanitizeError: (err: unknown) => (err instanceof Error ? err.message : String(err)),
}));

vi.mock("@/lib/crypto", () => ({ decrypt: vi.fn(() => "password") }));

const sendMailForAccount = vi.fn();

vi.mock("@/lib/email/send-mail", () => ({
  sendMailForAccount: (...args: unknown[]) => sendMailForAccount(...args),
}));

const replyHeadersFor = vi.fn();

vi.mock("@/lib/email/threading", () => ({
  replyHeadersFor: (...args: unknown[]) => replyHeadersFor(...args),
}));

vi.mock("@/lib/contacts/contacts", () => ({
  learnContactsFromSend: vi.fn().mockResolvedValue(undefined),
}));

import * as auth from "@/lib/auth";
import { POST } from "@/app/api/email/accounts/[accountId]/send/route";

const account = { id: "acc-1", userId: "user-1", email: "me@example.com" };

function request(body: Record<string, unknown>): NextRequest {
  return new NextRequest("http://saale.local/api/email/accounts/acc-1/send", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

const compose = { to: ["ada@example.com"], subject: "Re: Rechnung", body: "Danke" };

const params = { params: Promise.resolve({ accountId: "acc-1" }) };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(auth.requireAccountOwner).mockResolvedValue({ ok: true, account } as never);
  sendMailForAccount.mockResolvedValue({ messageId: "<sent@example.com>", sentFolder: "Sent" });
  replyHeadersFor.mockResolvedValue(null);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /api/email/accounts/:accountId/send", () => {
  it("carries the thread headers of the message a reply answers", async () => {
    replyHeadersFor.mockResolvedValue({
      inReplyTo: "<parent@example.com>",
      references: "<root@example.com> <parent@example.com>",
    });

    const response = await POST(request({ ...compose, inReplyTo: "msg-1" }), params);

    expect(response.status).toBe(200);
    expect(replyHeadersFor).toHaveBeenCalledWith({ userId: "user-1", messageId: "msg-1" });
    expect(sendMailForAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        inReplyTo: "<parent@example.com>",
        references: "<root@example.com> <parent@example.com>",
      }),
    );
  });

  it("sends a fresh message without headers when nothing is answered", async () => {
    await POST(request(compose), params);

    expect(replyHeadersFor).not.toHaveBeenCalled();
    expect(sendMailForAccount).toHaveBeenCalledWith(
      expect.not.objectContaining({ inReplyTo: expect.anything() }),
    );
  });

  it("sends anyway when the answered message has no usable id", async () => {
    const response = await POST(request({ ...compose, inReplyTo: "msg-gone" }), params);

    expect(response.status).toBe(200);
    expect(sendMailForAccount).toHaveBeenCalledWith(
      expect.not.objectContaining({ inReplyTo: expect.anything() }),
    );
  });

  it("refuses to send for an account the session does not own", async () => {
    vi.mocked(auth.requireAccountOwner).mockResolvedValue({
      ok: false,
      response: new Response(null, { status: 404 }) as never,
    } as never);

    const response = await POST(request(compose), params);

    expect(response.status).toBe(404);
    expect(sendMailForAccount).not.toHaveBeenCalled();
  });
});
