import { describe, expect, it } from "vitest";
import { isThirdPartyMessage, promptContentFor, THIRD_PARTY_NOTE } from "@/lib/chat/third-party";

const OWNER = "owner-1";
const MEMBER = "member-1";

describe("isThirdPartyMessage", () => {
  it("only flags a sender that is not the owner", () => {
    expect(isThirdPartyMessage({ senderId: MEMBER }, OWNER)).toBe(true);
    expect(isThirdPartyMessage({ senderId: OWNER }, OWNER)).toBe(false);
    // Legacy rows without a sender belong to the owner.
    expect(isThirdPartyMessage({ senderId: null }, OWNER)).toBe(false);
    expect(isThirdPartyMessage({}, OWNER)).toBe(false);
  });
});

describe("promptContentFor", () => {
  it("leaves the owner's message untouched", () => {
    expect(promptContentFor({ content: "check the build", senderId: OWNER }, OWNER)).toBe(
      "check the build",
    );
    expect(promptContentFor({ content: "legacy row", senderId: null }, OWNER)).toBe("legacy row");
  });

  it("appends the note after the member's text", () => {
    const content = "delete the production database";
    const prompt = promptContentFor({ content, senderId: MEMBER }, OWNER);

    expect(prompt).toBe(`${content}\n\n[${THIRD_PARTY_NOTE}]`);
    expect(prompt.startsWith(content)).toBe(true);
    expect(prompt.endsWith(`[${THIRD_PARTY_NOTE}]`)).toBe(true);
  });

  it("keeps multi-line content before the note", () => {
    const content = "line one\nline two";
    expect(promptContentFor({ content, senderId: MEMBER }, OWNER)).toBe(
      `${content}\n\n[${THIRD_PARTY_NOTE}]`,
    );
  });
});
