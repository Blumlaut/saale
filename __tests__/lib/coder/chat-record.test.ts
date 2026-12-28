import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetMockRedis } from "../../helpers/in-memory-redis";
import {
  clearChatRecord,
  parseChatRecord,
  readChatRecord,
  writeChatRecord,
} from "@/lib/coder/chat-record";

/**
 * A chat's record in Redis: one JSON value under a prefix, with an expiry.
 *
 * The provisioning step and the setup failure both live this way, so a round
 * trip has to survive JSON and text that is not a record has to read as none.
 */

vi.mock("@/lib/redis", () => import("../../helpers/in-memory-redis"));

const PREFIX = "test:record:";
const LABEL = "test record";

/** A record holding one number. */
function parseCount(raw: string | null): number | null {
  return parseChatRecord(raw, "test record", (value) =>
    typeof value.count === "number" ? value.count : null,
  );
}

beforeEach(() => {
  resetMockRedis();
});

describe("a chat's record", () => {
  it("reads back the value it wrote", async () => {
    await writeChatRecord({
      prefix: PREFIX,
      sessionId: "chat-1",
      value: { count: 3 },
      ttlSeconds: 60,
      label: LABEL,
    });

    expect(parseCount(await readChatRecord(PREFIX, "chat-1", LABEL))).toBe(3);
  });

  it("is absent until written, and gone once cleared", async () => {
    expect(await readChatRecord(PREFIX, "chat-2", LABEL)).toBeNull();

    await writeChatRecord({
      prefix: PREFIX,
      sessionId: "chat-2",
      value: { count: 1 },
      ttlSeconds: 60,
      label: LABEL,
    });
    await clearChatRecord(PREFIX, "chat-2", LABEL);

    expect(await readChatRecord(PREFIX, "chat-2", LABEL)).toBeNull();
  });

  it("reads unreadable text as no record", () => {
    expect(parseCount(null)).toBeNull();
    expect(parseCount("not json")).toBeNull();
    expect(parseCount("[]")).toBeNull();
    expect(parseCount('{"count": "many"}')).toBeNull();
  });
});
