"use client";

import { Button } from "@/components/ui/button";
import { Loader2, Sparkles } from "lucide-react";

/** The one action that turns a composer into a letter, written by the user's model. */
export function AiDraftControl({
  generating,
  disabled,
  onClick,
}: {
  generating: boolean;
  disabled?: boolean;
  onClick: () => void;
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
      {generating ? "Generating..." : "Draft with AI"}
    </Button>
  );
}
