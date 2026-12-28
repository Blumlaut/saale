"use client";

import { useState } from "react";
import { Archive } from "lucide-react";
import { GlassPanel, GlassPanelContent } from "@/components/ui/glass-panel";
import { Page } from "@/components/layout/page";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  clampAutoArchiveDays,
  clampRetentionDays,
  clampToInstanceWindow,
  DEFAULT_AUTO_ARCHIVE_DAYS,
  MAX_AUTO_ARCHIVE_DAYS,
  MAX_RETENTION_DAYS,
  resolveRetentionDays,
} from "@/lib/chat/archive-settings";
import { AutosavedPage } from "../components/save-state";
import { useUserSettings } from "../components/user-settings-provider";

/**
 * When conversations put themselves away, and when the ones nobody wants come
 * back are deleted.
 *
 * The number fields keep a draft and save when they are left, so a two-digit
 * window can be typed without every keystroke landing as a setting.
 */
export function ChatsSection() {
  const { settings, update, saveState } = useUserSettings();
  // Null while nothing is being typed, so the stored value shows again.
  const [idleDraft, setIdleDraft] = useState<string | null>(null);
  const [retentionDraft, setRetentionDraft] = useState<string | null>(null);

  const autoArchiveDays = settings?.autoArchiveDays ?? DEFAULT_AUTO_ARCHIVE_DAYS;
  const retentionDays = settings?.archivedRetentionDays ?? 0;
  const instanceCeiling = settings?.instanceArchivedRetentionDays ?? 0;
  const archiving = autoArchiveDays > 0;
  const effectiveRetention = resolveRetentionDays(retentionDays, instanceCeiling);

  const saveIdleDays = () => {
    if (idleDraft === null) return;
    // An empty field is someone mid-edit, and reading it as 0 would turn
    // archiving off when they look away.
    if (idleDraft.trim() === "") {
      setIdleDraft(null);
      return;
    }
    const days = clampAutoArchiveDays(idleDraft);
    setIdleDraft(null);
    if (days !== autoArchiveDays) update({ autoArchiveDays: days });
  };

  const saveRetentionDays = () => {
    if (retentionDraft === null) return;
    if (retentionDraft.trim() === "") {
      setRetentionDraft(null);
      return;
    }
    const days = clampRetentionDays(retentionDraft);
    setRetentionDraft(null);
    if (days !== retentionDays) update({ archivedRetentionDays: days });
  };

  return (
    <Page className="gap-0">
      <AutosavedPage state={saveState}>
        <GlassPanel>
          <GlassPanelContent className="space-y-6">
            <div>
              <h3 className="flex items-center gap-2 text-lg font-medium">
                <Archive className="h-5 w-5" />
                Archived chats
              </h3>
              <p className="text-muted-foreground mt-1 text-sm">
                An archived chat leaves the lists and stays searchable. Archiving a project chat
                takes its checkout with it.
              </p>
            </div>

            <div className="space-y-4">
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <Label htmlFor="auto-archive">Archive idle chats</Label>
                  <p className="text-muted-foreground mt-1 text-sm">
                    Archives a chat nobody wrote in for the number of days below. Pinned chats stay
                    where they are, and so does one whose checkout holds work that exists nowhere
                    else.
                  </p>
                </div>
                <span className="flex shrink-0 items-center gap-2 pt-1">
                  <Switch
                    id="auto-archive"
                    checked={archiving}
                    disabled={!settings}
                    onCheckedChange={(checked) =>
                      update({ autoArchiveDays: checked ? DEFAULT_AUTO_ARCHIVE_DAYS : 0 })
                    }
                  />
                </span>
              </div>

              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <Label htmlFor="auto-archive-days">Days without a message</Label>
                  <p className="text-muted-foreground mt-1 text-sm">
                    {archiving
                      ? "The days are counted from the chat's last message."
                      : "Archiving is off."}
                  </p>
                </div>
                <Input
                  id="auto-archive-days"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={MAX_AUTO_ARCHIVE_DAYS}
                  value={idleDraft ?? (archiving ? String(autoArchiveDays) : "")}
                  disabled={!settings || !archiving}
                  onChange={(event) => setIdleDraft(event.target.value)}
                  onBlur={saveIdleDays}
                  onKeyDown={(event) => event.key === "Enter" && saveIdleDays()}
                  className="h-8 w-24 shrink-0 text-sm"
                />
              </div>

              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <Label htmlFor="retention-days">Delete archived chats after</Label>
                  <p className="text-muted-foreground mt-1 text-sm">
                    {instanceCeiling > 0
                      ? `0 follows this instance's ${instanceCeiling} days, and nothing here goes past that.`
                      : "0 keeps archived chats forever."}{" "}
                    Deleting removes the chat, its messages and its attachments.
                  </p>
                </div>
                <Input
                  id="retention-days"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={instanceCeiling > 0 ? instanceCeiling : MAX_RETENTION_DAYS}
                  value={
                    retentionDraft ?? String(clampToInstanceWindow(retentionDays, instanceCeiling))
                  }
                  disabled={!settings}
                  onChange={(event) => setRetentionDraft(event.target.value)}
                  onBlur={saveRetentionDays}
                  onKeyDown={(event) => event.key === "Enter" && saveRetentionDays()}
                  className="h-8 w-24 shrink-0 text-sm"
                />
              </div>

              <p className="text-muted-foreground text-sm">
                {effectiveRetention > 0
                  ? `Archived chats are deleted ${effectiveRetention} ${effectiveRetention === 1 ? "day" : "days"} after they were archived.`
                  : "Archived chats are kept until you delete them."}
              </p>
            </div>
          </GlassPanelContent>
        </GlassPanel>
      </AutosavedPage>
    </Page>
  );
}
