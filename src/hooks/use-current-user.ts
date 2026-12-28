"use client";

import { useEffect, useState } from "react";
import { fetchJson } from "@/lib/http";

/**
 * The signed-in account, shared by every avatar and attribution on screen.
 * `/api/auth/get-session` runs once per page load. `setCurrentUserImage`
 * replaces the picture after an upload, so the new one shows without a reload.
 */

export interface CurrentUser {
  id: string;
  name: string;
  image: string | null;
}

interface SessionPayload {
  user?: { id?: string; name?: string | null; image?: string | null } | null;
}

let current: CurrentUser | null = null;
let loaded = false;
let pending: Promise<CurrentUser | null> | null = null;
/** An avatar set before the session answered, waiting to join the identity. */
let avatarOverride: string | null | undefined;
const listeners = new Set<(user: CurrentUser | null) => void>();

function publish(user: CurrentUser | null): void {
  current = user;
  loaded = true;
  for (const listener of listeners) listener(user);
}

function readUser(data: SessionPayload | null | undefined): CurrentUser | null {
  const user = data?.user;
  if (!user) return null;
  return { id: user.id ?? "", name: user.name ?? "", image: user.image ?? null };
}

function load(): Promise<CurrentUser | null> {
  pending ??= fetchJson<SessionPayload | null>("/api/auth/get-session")
    .then((data) => {
      // A picture set while the request was in flight is newer than the answer.
      if (!loaded) {
        const user = readUser(data);
        publish(user && avatarOverride !== undefined ? { ...user, image: avatarOverride } : user);
        avatarOverride = undefined;
      }
      return current;
    })
    .catch((err) => {
      // Left unloaded on purpose: the next consumer to mount asks again.
      console.error("Failed to load the signed-in user:", err);
      return current;
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}

/** Replace the picture every mounted avatar draws. */
export function setCurrentUserImage(image: string | null): void {
  if (current) publish({ ...current, image });
  else avatarOverride = image;
}

/** Drop the cached user. tests only. */
export function resetCurrentUserImage(): void {
  current = null;
  loaded = false;
  pending = null;
  avatarOverride = undefined;
  listeners.clear();
}

/** The signed-in user, or null while unknown or signed out. */
export function useCurrentUser(): CurrentUser | null {
  const [user, setUser] = useState<CurrentUser | null>(current);

  useEffect(() => {
    listeners.add(setUser);
    if (loaded) setUser(current);
    else void load();
    return () => {
      listeners.delete(setUser);
    };
  }, []);

  return user;
}

/** The signed-in user's id, or null while unknown or signed out. */
export function useCurrentUserId(): string | null {
  return useCurrentUser()?.id ?? null;
}
