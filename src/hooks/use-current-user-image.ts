"use client";

import { useCurrentUser } from "@/hooks/use-current-user";

export { resetCurrentUserImage, setCurrentUserImage } from "@/hooks/use-current-user";

/** The signed-in user's picture URL, or null when they have none (or it failed). */
export function useCurrentUserImage(): string | null {
  return useCurrentUser()?.image ?? null;
}
