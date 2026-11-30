import { describe, expect, it } from "vitest";
import { extractMessageContent } from "@/lib/telegram/content";

describe("extractMessageContent", () => {
  it("reads plain text", () => {
    expect(extractMessageContent({ text: "hallo" })).toEqual({ text: "hallo" });
  });

  it("takes the largest photo size and its caption", () => {
    const content = extractMessageContent({
      caption: "look at this",
      photo: [
        { file_id: "small", width: 90, height: 90, file_size: 900 },
        { file_id: "large", width: 1280, height: 1280, file_size: 90_000 },
      ],
    });

    expect(content).toEqual({
      caption: "look at this",
      fileInfo: {
        fileId: "large",
        width: 1280,
        height: 1280,
        fileSize: 90_000,
        mimeType: "image/jpeg",
      },
    });
  });

  it("keeps a document's own name and type", () => {
    const content = extractMessageContent({
      document: { file_id: "d1", file_name: "q3.pdf", mime_type: "application/pdf" },
    });

    expect(content?.fileInfo).toEqual({
      fileId: "d1",
      fileName: "q3.pdf",
      mimeType: "application/pdf",
      fileSize: undefined,
    });
  });

  it("names a voice note after the chat and message it arrived in", () => {
    const content = extractMessageContent({
      message_id: 42,
      chat: { id: 1234 },
      voice: { file_id: "v1", mime_type: "audio/ogg", file_size: 1234 },
    });

    expect(content).toEqual({
      fileInfo: {
        fileId: "v1",
        fileName: "voice_1234_42.ogg",
        mimeType: "audio/ogg",
        fileSize: 1234,
      },
    });
  });

  it("gives a voice note without a stated type the type Telegram sends", () => {
    const content = extractMessageContent({
      message_id: 7,
      chat: { id: 1 },
      voice: { file_id: "v2" },
    });

    expect(content?.fileInfo?.mimeType).toBe("audio/ogg");
  });

  it("ignores a message with nothing to act on", () => {
    expect(extractMessageContent({ sticker: { file_id: "s1" } })).toBeNull();
    expect(extractMessageContent({ voice: {} })).toBeNull();
  });
});
