import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: { calendar: { upsert: vi.fn() } },
}));

vi.mock("@/lib/ids", () => ({
  newId: () => "cal-new",
}));

import { prisma } from "@/lib/db";
import { upsertRemoteCalendar } from "@/lib/calendar/remote-calendars";

const remote = {
  url: "https://dav.example.com/cal/1",
  displayName: "Work",
  calendarColor: "#3b82f6",
  description: "Team calendar",
  ctag: "ctag-1",
  syncToken: "sync-1",
};

describe("upsertRemoteCalendar", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("keys the calendar by account and remote url, without the sync token by default", () => {
    upsertRemoteCalendar("acc-1", remote);

    expect(prisma.calendar.upsert).toHaveBeenCalledWith({
      where: { accountId_remoteId: { accountId: "acc-1", remoteId: remote.url } },
      update: {
        name: "Work",
        color: "#3b82f6",
        description: "Team calendar",
        ctag: "ctag-1",
      },
      create: {
        id: "cal-new",
        accountId: "acc-1",
        remoteId: remote.url,
        name: "Work",
        color: "#3b82f6",
        description: "Team calendar",
        ctag: "ctag-1",
      },
    });
  });

  it("stores the sync token when the sync path asks for it", () => {
    upsertRemoteCalendar("acc-1", remote, { includeSyncToken: true });

    const call = vi.mocked(prisma.calendar.upsert).mock.calls[0]![0];
    expect(call.update).toMatchObject({ syncToken: "sync-1" });
    expect(call.create).toMatchObject({ syncToken: "sync-1" });
  });

  it("falls back to an empty remote id and unnamed title", () => {
    upsertRemoteCalendar("acc-1", {} as never);

    const call = vi.mocked(prisma.calendar.upsert).mock.calls[0]![0];
    expect(call.where.accountId_remoteId?.remoteId).toBe("");
    expect(call.create).toMatchObject({ name: "Unnamed" });
  });
});
