import { describe, it, expect } from "vitest";
import {
  clampAutoArchiveDays,
  clampRetentionDays,
  DEFAULT_AUTO_ARCHIVE_DAYS,
  MAX_AUTO_ARCHIVE_DAYS,
  MAX_RETENTION_DAYS,
  resolveRetentionDays,
  retentionLabel,
} from "@/lib/chat/archive-settings";

describe("clampAutoArchiveDays", () => {
  it("keeps a sane window as typed", () => {
    expect(clampAutoArchiveDays(0)).toBe(0);
    expect(clampAutoArchiveDays(30)).toBe(30);
    expect(clampAutoArchiveDays("12")).toBe(12);
    expect(clampAutoArchiveDays(MAX_AUTO_ARCHIVE_DAYS)).toBe(MAX_AUTO_ARCHIVE_DAYS);
  });

  it("brings a runaway window back to the bound", () => {
    expect(clampAutoArchiveDays(MAX_AUTO_ARCHIVE_DAYS + 1)).toBe(MAX_AUTO_ARCHIVE_DAYS);
    expect(clampAutoArchiveDays(-4)).toBe(0);
    expect(clampAutoArchiveDays(12.6)).toBe(13);
  });

  it("falls back to the default for a value that is not a number", () => {
    expect(clampAutoArchiveDays(null)).toBe(DEFAULT_AUTO_ARCHIVE_DAYS);
    expect(clampAutoArchiveDays("soon")).toBe(DEFAULT_AUTO_ARCHIVE_DAYS);
    expect(clampAutoArchiveDays(undefined)).toBe(DEFAULT_AUTO_ARCHIVE_DAYS);
  });
});

describe("clampRetentionDays", () => {
  it("keeps 0 as 'no window of my own'", () => {
    expect(clampRetentionDays(0)).toBe(0);
    expect(clampRetentionDays(null)).toBe(0);
    expect(clampRetentionDays("nonsense")).toBe(0);
  });

  it("bounds a window from above and below", () => {
    expect(clampRetentionDays(7)).toBe(7);
    expect(clampRetentionDays(-7)).toBe(0);
    expect(clampRetentionDays(MAX_RETENTION_DAYS + 5)).toBe(MAX_RETENTION_DAYS);
  });
});

describe("resolveRetentionDays", () => {
  it("keeps everything when neither side asked for a window", () => {
    expect(resolveRetentionDays(0, 0)).toBe(0);
  });

  it("follows the instance while the account has no window of its own", () => {
    expect(resolveRetentionDays(0, 90)).toBe(90);
  });

  it("lets an account shorten the instance's window", () => {
    expect(resolveRetentionDays(7, 90)).toBe(7);
  });

  it("never lets an account outlast the instance", () => {
    expect(resolveRetentionDays(365, 90)).toBe(90);
  });

  it("leaves the account its own window when the instance set none", () => {
    expect(resolveRetentionDays(7, 0)).toBe(7);
  });
});

describe("retentionLabel", () => {
  it("says what the two ends of the range mean", () => {
    expect(retentionLabel(0)).toBe("Kept forever");
    expect(retentionLabel(1)).toBe("Deleted after 1 day");
    expect(retentionLabel(30)).toBe("Deleted after 30 days");
  });
});
