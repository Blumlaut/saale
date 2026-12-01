"use client";

import { Button } from "@/components/ui/button";
import { Loader2, Sparkles } from "lucide-react";

/**
 * The one action that turns a composer into a letter: the user's model writes
 * it, in the writing style settings hold.
 */
export function AiDraftControl({
  generating,
  disabled,
  onClick,
  label = "AI Draft",
}: {
  generating: boolean;
  disabled?: boolean;
  onClick: () => void;
  label?: string;
}) {
  return (
    <Button
      variant="ghost"
      size="sm"
      className="h-6 gap-1 px-2 text-xs"
      onClick={onClick}
      disabled={generating || disabled}
    >
      {generating ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
      {generating ? "Generating..." : label}
    </Button>
  );
}
