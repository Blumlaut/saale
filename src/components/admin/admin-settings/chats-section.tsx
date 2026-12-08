"use client";

import { useState } from "react";
import { PageSection } from "@/components/layout/page";
import { MAX_RETENTION_DAYS } from "@/lib/chat/archive-settings";
import { NumberRow } from "./settings-rows";
import { AdminSettingsFrame } from "./settings-frame";
import { useAdminSettings } from "./use-admin-settings";

/** How long an archived conversation is kept, and how long an account may keep one. */
export function ChatsSection() {
  const { settings, loading, saving, saveStatus, save } = useAdminSettings();
  const [retention, setRetention] = useState<string | null>(null);

  const retentionValue = retention ?? String(settings?.archivedRetentionDays ?? 0);
  const saveAll = () => void save({ archivedRetentionDays: Number(retentionValue) });

  return (
    <AdminSettingsFrame loading={loading} saving={saving} status={saveStatus} onSave={saveAll}>
      <PageSection title="Archived chats">
        <NumberRow
          id="archived-retention-days"
          label="Longest an archived chat is kept"
          description="The longest an archived chat is kept before it is deleted for good. An account may pick a shorter window. 0 leaves the window to each account, and an account with no window of its own keeps its archived chats forever."
          value={retentionValue}
          onChange={setRetention}
          min={0}
          max={MAX_RETENTION_DAYS}
          unit="days"
        />
      </PageSection>
    </AdminSettingsFrame>
  );
}
