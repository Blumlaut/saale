import { describe, it, expect } from "vitest";
import { emailSyncResponse } from "@/lib/email/route-response";

describe("emailSyncResponse", () => {
  it("answers a finished sync with its counts", async () => {
    const response = await emailSyncResponse(async () => ({
      newMessages: 2,
      updatedMessages: 1,
      errors: ["skipped a folder"],
    }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      synced: true,
      newMessages: 2,
      updatedMessages: 1,
      errors: ["skipped a folder"],
    });
  });

  it("answers a failed sync with 500 and the reason", async () => {
    const response = await emailSyncResponse(async () => {
      throw new Error("IMAP connection refused");
    });

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ synced: false, error: "IMAP connection refused" });
  });
});
