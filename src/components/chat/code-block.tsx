"use client";

import React, { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { cn } from "@/lib/utils";

const COPY_RESET_MS = 2000;

/** A fenced block as text, with a copy button. */
export function CodeBlock({ children, className, ...rest }: React.ComponentProps<"pre">) {
  const preRef = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    };
  }, []);

  const handleCopy = async () => {
    // innerText reflects rendered text; jsdom only implements textContent.
    const text = preRef.current?.innerText ?? preRef.current?.textContent;
    if (text === undefined) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      timeoutRef.current = setTimeout(() => setCopied(false), COPY_RESET_MS);
    } catch (err) {
      console.error("Failed to copy code to clipboard:", err);
    }
  };

  return (
    <div className="group/code bg-card border-border relative my-2 overflow-hidden rounded-xl border last:mb-0">
      <button
        type="button"
        onClick={handleCopy}
        aria-label={copied ? "Code copied" : "Copy code"}
        title={copied ? "Copied" : "Copy code"}
        className="bg-muted text-muted-foreground hover:bg-accent hover:text-foreground absolute top-2 right-2 z-10 rounded-md p-1.5 opacity-0 transition-opacity group-hover/code:opacity-100 focus-visible:opacity-100 any-pointer-coarse:opacity-100"
      >
        {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
      </button>
      <pre
        ref={preRef}
        className={cn(
          "text-foreground overflow-x-auto p-4 font-mono text-xs leading-relaxed",
          className,
        )}
        {...rest}
      >
        {children}
      </pre>
    </div>
  );
}
