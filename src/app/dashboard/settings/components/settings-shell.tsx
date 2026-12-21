"use client";

import { GlassPanel, GlassPanelContent } from "@/components/ui/glass-panel";
import { Skeleton, SkeletonRegion } from "@/components/ui/skeleton";
import { UserSettingsProvider, useUserSettings } from "./user-settings-provider";
import { SettingsSectionPicker } from "./settings-section-picker";

/**
 * Frame for every settings page: one settings load for the area, and the phone
 * section picker above the content. The desktop nav lives in the top bar.
 */
export function SettingsShell({ children }: { children: React.ReactNode }) {
  return (
    <UserSettingsProvider>
      <div className="flex h-full min-h-0 flex-col gap-3">
        <SettingsSectionPicker />
        <SettingsContent>{children}</SettingsContent>
      </div>
    </UserSettingsProvider>
  );
}

function SettingsSkeleton() {
  return (
    <SkeletonRegion
      label="Loading settings"
      className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto"
    >
      <GlassPanel>
        <GlassPanelContent className="space-y-5">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-2">
              <Skeleton className="h-4 w-36 rounded-md" />
              <Skeleton className="h-3 w-72 rounded-md" />
            </div>
            <Skeleton className="h-8 w-24 rounded-lg" />
          </div>
          {[0, 1, 2].map((index) => (
            <div key={index} className="flex items-center justify-between gap-4">
              <div className="space-y-1.5">
                <Skeleton className={index === 0 ? "h-3 w-32 rounded-md" : "h-3 w-28 rounded-md"} />
                <Skeleton className="h-2.5 w-60 rounded-md" />
              </div>
              <Skeleton className="h-5 w-9 rounded-full" />
            </div>
          ))}
        </GlassPanelContent>
      </GlassPanel>
    </SkeletonRegion>
  );
}

function SettingsContent({ children }: { children: React.ReactNode }) {
  const { loading } = useUserSettings();

  if (loading) return <SettingsSkeleton />;

  return <div className="min-h-0 flex-1">{children}</div>;
}
