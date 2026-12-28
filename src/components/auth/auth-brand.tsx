import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";

/** The Saale lockup and the page's opening line, shared by the auth forms. */
export function AuthBrand({ subtitle, children }: { subtitle: string; children?: ReactNode }) {
  return (
    <div className="text-center">
      <div className="mb-4 flex items-center justify-center gap-2">
        <ChevronRight className="text-primary h-6 w-6" />
        <span className="text-2xl font-bold tracking-tight">Saale</span>
      </div>
      <p className="text-muted-foreground text-sm">{subtitle}</p>
      {children}
    </div>
  );
}
