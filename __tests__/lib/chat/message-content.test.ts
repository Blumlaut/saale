import { describe, expect, it } from "vitest";
import {
  MAX_USER_MESSAGE_CHARS,
  requiredMessageText,
  sanitizeMessageText,
} from "@/lib/chat/message-content";

describe("sanitizeMessageText", () => {
  it("strips null bytes and caps the length", () => {
    expect(sanitizeMessageText("a\0b")).toBe("ab");
    expect(sanitizeMessageText("x".repeat(MAX_USER_MESSAGE_CHARS + 5))).toHaveLength(
      MAX_USER_MESSAGE_CHARS,
    );
  });
});

describe("requiredMessageText", () => {
  it("accepts text and sanitizes it", () => {
    expect(requiredMessageText(" hello\0")).toBe(" hello");
  });

  it("refuses blank or non-string input", () => {
    expect(requiredMessageText("   ")).toBeNull();
    expect(requiredMessageText(42)).toBeNull();
    expect(requiredMessageText(undefined)).toBeNull();
  });
});
