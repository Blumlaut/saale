import { describe, it, expect } from "vitest";
import { readHeaderList, parseThreadHeaders } from "@/lib/email/header";

describe("readHeaderList", () => {
  it("keeps every occurrence, in the order the server wrote them", () => {
    const raw = [
      "Received: from a.example by mx.example",
      "Return-Path: <bounce@spam.example>",
      "Received: from b.example by a.example",
    ].join("\r\n");

    expect(readHeaderList(raw)).toEqual([
      { name: "Received", value: "from a.example by mx.example" },
      { name: "Return-Path", value: "<bounce@spam.example>" },
      { name: "Received", value: "from b.example by a.example" },
    ]);
  });

  it("joins folded lines back onto their header", () => {
    const raw = "DKIM-Signature: v=1; a=rsa-sha256;\r\n\td=example.com;\r\n\tb=abc";

    expect(readHeaderList(raw)).toEqual([
      { name: "DKIM-Signature", value: "v=1; a=rsa-sha256; d=example.com; b=abc" },
    ]);
  });

  it("stops at the blank line between headers and body", () => {
    const raw = "Subject: hi\r\nX-Spam: yes\r\n\r\nReceived: not a header\r\n";

    expect(readHeaderList(raw).map((header) => header.name)).toEqual(["Subject", "X-Spam"]);
  });

  it("answers nothing for a message without a header block", () => {
    expect(readHeaderList(undefined)).toEqual([]);
    expect(readHeaderList("")).toEqual([]);
  });
});

describe("parseThreadHeaders", () => {
  it("reads the ids out of the header block", () => {
    const raw = Buffer.from(
      "Message-ID: <abc@example.com>\r\nReferences: <one@example.com> <two@example.com>\r\n",
    );

    expect(parseThreadHeaders(raw)).toEqual({
      messageId: "<abc@example.com>",
      references: "<one@example.com> <two@example.com>",
    });
  });

  it("answers null for headers the block does not carry", () => {
    expect(parseThreadHeaders(Buffer.from("Subject: hi\r\n"))).toEqual({
      messageId: null,
      references: null,
    });
  });
});
