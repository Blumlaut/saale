"use client";

import type { ReactNode } from "react";
import { MoreVertical } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/** A provider row's action menu: one icon button holding the row's actions. */
export function ProviderRowMenu({ name, children }: { name: string; children: ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={(triggerProps) => (
          <Button variant="ghost" size="icon-sm" className="shrink-0" {...triggerProps}>
            <MoreVertical className="h-3.5 w-3.5" />
            <span className="sr-only">Actions for {name}</span>
          </Button>
        )}
      />
      <DropdownMenuContent align="end">{children}</DropdownMenuContent>
    </DropdownMenu>
  );
}
