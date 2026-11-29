import { describe, it, expect } from "vitest";
import { composeMessage } from "@/lib/email/compose";

/** Read one header out of a raw MIME message, unfolded. */
function header(raw: Buffer, name: string): string | null {
  const lines = raw.toString().split("\r\n");
  const index = lines.findIndex((l) => l.toLowerCase().startsWith(`${name.toLowerCase()}:`));
  return index === -1 ? null : lines[index]!.slice(name.length + 1).trim();
}

const base = {
  from: "me@example.com",
  to: ["you@example.com"],
  subject: "Re: invoice",
  body: "body",
};

describe("composeMessage", () => {
  it("carries the thread ids so the answer lands in the same conversation", async () => {
    const { raw } = await composeMessage({
      ...base,
      inReplyTo: "<orig@example.com>",
      references: "<root@example.com> <orig@example.com>",
    });

    expect(header(raw, "In-Reply-To")).toBe("<orig@example.com>");
    expect(header(raw, "References")).toBe("<root@example.com> <orig@example.com>");
  });

  it("drops Bcc from a message that is going out", async () => {
    const { raw } = await composeMessage({ ...base, bcc: ["audit@example.com"] });

    expect(header(raw, "Bcc")).toBeNull();
  });

  it("keeps Bcc in a draft, which only the sender reads", async () => {
    const { raw } = await composeMessage(
      { ...base, bcc: ["audit@example.com"] },
      { keepBcc: true },
    );

    expect(header(raw, "Bcc")).toBe("audit@example.com");
  });

  it("reports the Message-ID and Date the raw copy carries", async () => {
    const { messageId, raw, date } = await composeMessage(base);

    expect(header(raw, "Message-ID")).toBe(messageId);
    expect(Math.floor(new Date(header(raw, "Date")!).getTime() / 1000)).toBe(
      Math.floor(date.getTime() / 1000),
    );
  });
});
