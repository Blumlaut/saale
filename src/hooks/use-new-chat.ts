"use client";

import { useCallback } from "react";
import { useRouter } from "next/navigation";
import { createChatSession } from "@/lib/chat-session";

/**
 * Create a chat in the given mode and open it.
 *
 * The chat list's New Chat button and the welcome panel's both use this, so a
 * fresh chat opens the same way from either.
 */
export function useNewChat(temporary: boolean): () => void {
  const router = useRouter();

  return useCallback(() => {
    createChatSession({ temporary })
      .then((session) => router.push(`/dashboard/chat/${session.id}`))
      .catch((err) => {
        console.error("Failed to create chat session:", err);
      });
  }, [router, temporary]);
}
