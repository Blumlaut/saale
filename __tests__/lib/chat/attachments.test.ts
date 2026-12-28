import { beforeEach, describe, expect, it, vi } from "vitest";
import { FileNotFoundError, FileUploadError } from "@/lib/files/errors";

const mockAdoptChatUpload = vi.fn();

vi.mock("@/lib/file-attachment", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/file-attachment")>()),
  adoptChatUpload: (...args: unknown[]) => mockAdoptChatUpload(...args),
}));

import { adoptChatAttachments } from "@/lib/chat/attachments";

function staged(overrides: Record<string, unknown> = {}) {
  return {
    uploadId: "up-1",
    fileName: "photo.png",
    mimeType: "image/png",
    size: 10,
    ...overrides,
  };
}

beforeEach(() => {
  mockAdoptChatUpload.mockReset();
});

describe("adoptChatAttachments", () => {
  it("adopts each staged upload and keeps the name the user gave it", async () => {
    const stored = { storageId: "s1", storagePath: "files/s1-photo.png", safeName: "photo.png" };
    mockAdoptChatUpload.mockResolvedValue({ stored, agentPath: "/home/u/uploads/photo.png" });
    const ref = staged();

    const result = await adoptChatAttachments("user-1", [ref]);

    expect(result).toEqual({
      ok: true,
      attachments: [
        {
          stored,
          agentPath: "/home/u/uploads/photo.png",
          fileName: "photo.png",
          mimeType: "image/png",
          size: 10,
        },
      ],
    });
    expect(mockAdoptChatUpload).toHaveBeenCalledWith("user-1", ref, {});
  });

  it("refuses an empty file before adopting anything", async () => {
    const result = await adoptChatAttachments("user-1", [staged({ size: 0 })]);

    expect(result).toEqual({ ok: false, error: "File is empty" });
    expect(mockAdoptChatUpload).not.toHaveBeenCalled();
  });

  it("names the file when its staged upload is gone or short", async () => {
    mockAdoptChatUpload.mockRejectedValueOnce(new FileNotFoundError("staged"));
    expect(await adoptChatAttachments("user-1", [staged()])).toEqual({
      ok: false,
      error: "photo.png: Not found: staged",
    });

    mockAdoptChatUpload.mockRejectedValueOnce(
      new FileUploadError("Upload incomplete: 4 of 10 bytes"),
    );
    expect(await adoptChatAttachments("user-1", [staged()])).toEqual({
      ok: false,
      error: "photo.png: Upload incomplete: 4 of 10 bytes",
    });
  });

  it("lets an unexpected failure surface", async () => {
    mockAdoptChatUpload.mockRejectedValue(new Error("disk on fire"));

    await expect(adoptChatAttachments("user-1", [staged()])).rejects.toThrow("disk on fire");
  });
});
