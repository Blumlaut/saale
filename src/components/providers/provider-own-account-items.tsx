"use client";

import { Key, Shield } from "lucide-react";

import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import type { ProviderCatalogView } from "@/lib/providers/catalog";
import type { ProviderAuthType } from "@/lib/providers/login";

/**
 * Signing in to a provider that already reaches the caller through the admin's
 * account. Every method Pi defines is offered, and the resulting credential is
 * written to the caller's own scope, where it takes over from the global one.
 */
export function ProviderOwnAccountItems({
  entry,
  onConnect,
}: {
  entry: ProviderCatalogView;
  onConnect: (entry: ProviderCatalogView, authType: ProviderAuthType) => void;
}) {
  return entry.methods.map((method) => (
    <DropdownMenuItem key={method.type} onClick={() => onConnect(entry, method.type)}>
      {method.type === "oauth" ? (
        <Shield className="mr-2 h-3.5 w-3.5" />
      ) : (
        <Key className="mr-2 h-3.5 w-3.5" />
      )}
      {method.type === "oauth" ? "Sign in with my account" : "Use my own API key"}
    </DropdownMenuItem>
  ));
}
