"use client";

import { createContext, useContext, type ReactNode } from "react";
import { defaultFeatures, type FeatureKey, type FeatureMap } from "@/lib/permissions/features";

const FeaturesContext = createContext<FeatureMap>(defaultFeatures());

/**
 * The features this account has, resolved once by the layout that renders the
 * shell.
 *
 * Server-side gating already keeps a switched-off feature's tools out of a
 * session; this is what keeps its switches and its tabs off the screen. The
 * registry defaults are the fallback for a tree rendered without a provider.
 */
export function FeaturesProvider({
  features,
  children,
}: {
  features: FeatureMap;
  children: ReactNode;
}) {
  return <FeaturesContext.Provider value={features}>{children}</FeaturesContext.Provider>;
}

/** Every feature this account has. */
export function useFeatures(): FeatureMap {
  return useContext(FeaturesContext);
}

/** Whether one feature is on for this account. */
export function useFeature(feature: FeatureKey): boolean {
  return useContext(FeaturesContext)[feature];
}
