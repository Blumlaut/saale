"use client";

import { createContext, useCallback, useMemo, useState } from "react";
import { CommandPalette } from "@/components/layout/command-palette";
import { useRequiredContext } from "@/hooks/use-required-context";

interface CommandPaletteContextValue {
  open: boolean;
  setOpen: (open: boolean) => void;
  /** Show the box, from a button or a keyboard shortcut. */
  show: () => void;
  toggle: () => void;
}

const CommandPaletteContext = createContext<CommandPaletteContextValue | null>(null);

/** The one ⌘K box the shell renders, wherever it is opened from. */
const MISSING_PROVIDER = "useCommandPalette must be used within a CommandPaletteProvider";

export function useCommandPalette(): CommandPaletteContextValue {
  return useRequiredContext(CommandPaletteContext, MISSING_PROVIDER);
}

export function CommandPaletteProvider({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const show = useCallback(() => setOpen(true), []);
  const toggle = useCallback(() => setOpen((current) => !current), []);

  const value = useMemo(() => ({ open, setOpen, show, toggle }), [open, show, toggle]);

  return (
    <CommandPaletteContext.Provider value={value}>
      {children}
      <CommandPalette open={open} onOpenChange={setOpen} />
    </CommandPaletteContext.Provider>
  );
}
