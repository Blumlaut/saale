import { beforeEach, describe, expect, it, vi } from "vitest";

const mockReadImage = vi.fn();

vi.mock("@/lib/image-attachment", () => ({
  readImageAsBase64: (...args: unknown[]) => mockReadImage(...args),
}));

import { loadAttachmentImages } from "@/lib/chat/attachment-images";

beforeEach(() => {
  mockReadImage.mockReset();
});

describe("loadAttachmentImages", () => {
  it("loads only image attachments", async () => {
    mockReadImage.mockResolvedValue({ data: "abc", mimeType: "image/webp" });

    const images = await loadAttachmentImages(
      "user-1",
      [
        { storagePath: "files/a.png", mimeType: "image/png" },
        { storagePath: "files/b.pdf", mimeType: "application/pdf" },
      ],
      "message",
    );

    expect(images).toEqual([{ type: "image", data: "abc", mimeType: "image/webp" }]);
    expect(mockReadImage).toHaveBeenCalledTimes(1);
    expect(mockReadImage).toHaveBeenCalledWith("user-1", "files/a.png");
  });

  it("skips a failing image, logs it, and keeps the rest", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockReadImage.mockRejectedValueOnce(new Error("gone"));
    mockReadImage.mockResolvedValueOnce({ data: "ok", mimeType: "image/png" });

    const images = await loadAttachmentImages(
      "user-1",
      [
        { storagePath: "files/1.png", mimeType: "image/png" },
        { storagePath: "files/2.png", mimeType: "image/png" },
      ],
      "steered message",
    );

    expect(images).toEqual([{ type: "image", data: "ok", mimeType: "image/png" }]);
    expect(errorSpy).toHaveBeenCalledWith(
      "Failed to load image for steered message:",
      expect.any(Error),
    );
    errorSpy.mockRestore();
  });
});
