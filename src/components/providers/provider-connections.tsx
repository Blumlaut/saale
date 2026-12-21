"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle,
  Key,
  Loader2,
  MoreVertical,
  Plus,
  ScanEye,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";

import {
  EMPTY_ENDPOINT_DEFAULTS,
  ProviderAddSheet,
  type AddSheetMode,
  type EndpointDefaults,
  type EndpointDraft,
} from "@/components/providers/provider-add-sheet";
import {
  ProviderLoginSheet,
  type ProviderLoginTarget,
} from "@/components/providers/provider-login-sheet";
import { ProviderOwnAccountItems } from "@/components/providers/provider-own-account-items";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { PageAction, PageActions } from "@/components/layout/page";
import { GlassPanel, GlassPanelContent } from "@/components/ui/glass-panel";
import { Separator } from "@/components/ui/separator";
import { deleteJson, patchJson, postJson } from "@/lib/http";
import { OVERLAY_EXIT_MS } from "@/lib/utils";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import type { ProviderCatalogView } from "@/lib/providers/catalog";
import type { ProviderAuthType } from "@/lib/providers/login";

/**
 * Which providers this scope has linked, and how to link the rest.
 *
 * The list *is* Pi's provider catalog. Saale adds no providers of its own
 * except the OpenAI-compatible endpoint, which Pi cannot know about. Every other
 * row is connected by running Pi's own sign-in flow for that provider, so a
 * provider Pi gains is configurable here the day the package is updated.
 */

/** Feedback from the last endpoint import or capability probe. */
type DiscoveryInfo =
  | { kind: "import"; modelCount: number; visionModels?: number; error?: string }
  | {
      kind: "detect";
      modelCount: number;
      detected: number;
      /** How many of those accept images. */
      visionModels: number;
      /** How many came with a context window. */
      contextWindows: number;
      unprobed: number;
    };

export interface ConfiguredProviderRow {
  id: string;
  provider: string;
  label: string;
  baseUrl: string | null;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  displayName: string;
}

interface ProviderConnectionsProps {
  /** Which credential scope the endpoints read and write. */
  scope: "user" | "global";
  /** Called after models may have changed (a sign-in, an import, a disconnect). */
  onChanged?: () => void;
}

/** The API surface for each scope. the only difference between user and admin. */
function endpointsFor(scope: "user" | "global") {
  const base = scope === "global" ? "/api/admin/providers" : "/api/providers";
  return {
    providers: base,
    login: `${base}/login`,
    answer: `${base}/login/answer`,
    capabilities: `${base}/capabilities`,
  };
}

export function ProviderConnections({ scope, onChanged }: ProviderConnectionsProps) {
  const endpoints = useMemo(() => endpointsFor(scope), [scope]);

  // Held in a ref so a caller's inline callback cannot change `loadAll`'s
  // identity. that would re-run the load effect on every render.
  const onChangedRef = useRef(onChanged);
  useEffect(() => {
    onChangedRef.current = onChanged;
  }, [onChanged]);

  const [catalog, setCatalog] = useState<ProviderCatalogView[]>([]);
  const [rows, setRows] = useState<ConfiguredProviderRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [addOpen, setAddOpen] = useState(false);
  const [addMode, setAddMode] = useState<AddSheetMode>("browse");
  /** The endpoint the form edits, or null while it adds a new one. */
  const [endpointTarget, setEndpointTarget] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [loginTarget, setLoginTarget] = useState<ProviderLoginTarget | null>(null);
  const [status, setStatus] = useState<"idle" | "success" | "error">("idle");
  const [errorText, setErrorText] = useState("");
  const [discoveryInfo, setDiscoveryInfo] = useState<DiscoveryInfo | null>(null);
  const [detecting, setDetecting] = useState<string | null>(null);
  const [pendingDisconnect, setPendingDisconnect] = useState<{
    provider: string;
    name: string;
  } | null>(null);

  /** What the add sheet opens once it has slid away. */
  const sheetExitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (sheetExitTimer.current) clearTimeout(sheetExitTimer.current);
    },
    [],
  );

  /**
   * Reload the provider list. `changed` marks a load that follows a mutation:
   * only then does the caller hear about it, because pickers and inventories
   * fetch on mount and a first-load notice would only make them fetch twice.
   */
  const loadAll = useCallback(
    async (changed = false) => {
      try {
        const data = await fetch(endpoints.providers).then((response) => response.json());
        setCatalog(data.availableProviders ?? []);
        setRows(data.providers ?? []);
        if (changed) onChangedRef.current?.();
      } catch (err) {
        console.error("Failed to load providers:", err);
      } finally {
        setLoading(false);
      }
    },
    [endpoints.providers],
  );

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (status !== "idle") {
      const timer = setTimeout(() => setStatus("idle"), 3000);
      return () => clearTimeout(timer);
    }
  }, [status]);

  useEffect(() => {
    if (discoveryInfo) {
      const timer = setTimeout(() => setDiscoveryInfo(null), 8000);
      return () => clearTimeout(timer);
    }
  }, [discoveryInfo]);

  /**
   * The endpoint row the form is editing. A globally configured endpoint is an
   * admin's. the form never prefills from it, so saving cannot copy it into a
   * row of the caller's own by accident.
   */
  const endpointRow =
    endpointTarget === null ? null : (rows.find((row) => row.provider === endpointTarget) ?? null);

  const endpointDefaults = useMemo<EndpointDefaults>(() => {
    if (!endpointRow) return EMPTY_ENDPOINT_DEFAULTS;
    return {
      exists: true,
      apiKey: "",
      label: endpointRow.label,
      baseUrl: endpointRow.baseUrl ?? "",
      contextWindow: endpointRow.contextWindow ? String(endpointRow.contextWindow) : "",
      maxOutputTokens: endpointRow.maxOutputTokens ? String(endpointRow.maxOutputTokens) : "",
    };
  }, [endpointRow]);

  const linked = catalog.filter((entry) => entry.configured);

  const openAddSheet = () => {
    setAddMode("browse");
    setAddOpen(true);
  };

  /** Open the endpoint form, on an existing endpoint or on a new one (`null`). */
  const openEndpointForm = (provider: string | null) => {
    setEndpointTarget(provider);
    setAddMode("endpoint");
    setAddOpen(true);
  };

  const requestDisconnect = (provider: string, name?: string) => {
    setPendingDisconnect({
      provider,
      name: name ?? catalog.find((entry) => entry.id === provider)?.name ?? provider,
    });
  };

  /** Unlink from the manage sheet, which has to slide away before the box opens. */
  const handleSheetDisconnect = (entry: ProviderCatalogView) => {
    setAddOpen(false);
    sheetExitTimer.current = setTimeout(() => {
      requestDisconnect(entry.id, entry.name);
    }, OVERLAY_EXIT_MS);
  };

  /** Start a sign-in right away, from a row on the page itself. */
  const openLogin = (entry: ProviderCatalogView, authType: ProviderAuthType) => {
    setLoginTarget({ providerId: entry.id, providerName: entry.name, authType });
  };

  const handleConnect = (entry: ProviderCatalogView, authType: ProviderAuthType) => {
    setAddOpen(false);
    sheetExitTimer.current = setTimeout(() => {
      openLogin(entry, authType);
    }, OVERLAY_EXIT_MS);
  };

  const handleDisconnect = async () => {
    if (!pendingDisconnect) return;
    try {
      await deleteJson(
        `${endpoints.providers}?provider=${encodeURIComponent(pendingDisconnect.provider)}`,
      );
      await loadAll(true);
    } catch (err) {
      console.error("Failed to disconnect the provider:", err);
      throw err;
    }
  };

  const handleSaveEndpoint = async (draft: EndpointDraft) => {
    setSaving(true);
    try {
      const data = await postJson<{
        modelCount?: number;
        modelError?: string;
        visionModels?: number;
      }>(endpoints.providers, {
        provider: endpointTarget ?? undefined,
        apiKey: draft.apiKey,
        label: draft.label,
        baseUrl: draft.baseUrl,
        contextWindow: draft.contextWindow || undefined,
        maxOutputTokens: draft.maxOutputTokens || undefined,
      });
      setStatus("success");
      setAddOpen(false);
      setEndpointTarget(null);
      if (data.modelCount !== undefined) {
        setDiscoveryInfo({
          kind: "import",
          modelCount: data.modelCount,
          ...(data.modelError ? { error: data.modelError } : {}),
          ...(data.visionModels ? { visionModels: data.visionModels } : {}),
        });
      }
      await loadAll(true);
    } catch (err) {
      setStatus("error");
      setErrorText(err instanceof Error ? err.message : "Request failed");
    }
    setSaving(false);
  };

  const handleSaveLimits = async (draft: EndpointDraft) => {
    if (!endpointTarget) return;
    setSaving(true);
    try {
      await patchJson(endpoints.providers, {
        provider: endpointTarget,
        contextWindow: draft.contextWindow || undefined,
        maxOutputTokens: draft.maxOutputTokens || undefined,
      });
      setAddOpen(false);
      await loadAll(true);
    } catch (err) {
      console.error("Failed to save provider limits:", err);
      setStatus("error");
      setErrorText(err instanceof Error ? err.message : "Failed to save limits");
    }
    setSaving(false);
  };

  /**
   * Ask the endpoint about its models. the window each one runs at, and
   * whether it takes images. and store the answers.
   *
   * A button rather than something automatic: a load-on-demand proxy like
   * llama-swap charges a probe with a model load, so the sweep is the user's
   * call, and a failed probe must not be mistaken for "no model here sees
   * images".
   */
  const handleDetectCapabilities = async (provider: string) => {
    setDetecting(provider);
    try {
      const data = await postJson<{
        modelCount: number;
        detected: number;
        visionModels: number;
        contextWindows: number;
        unprobed: number;
      }>(endpoints.capabilities, { provider });
      setDiscoveryInfo({
        kind: "detect",
        modelCount: data.modelCount,
        detected: data.detected,
        visionModels: data.visionModels,
        contextWindows: data.contextWindows,
        unprobed: data.unprobed,
      });
      onChangedRef.current?.();
    } catch (err) {
      console.error("Failed to detect provider capabilities:", err);
      setStatus("error");
      setErrorText(err instanceof Error ? err.message : "Detection failed");
    }
    setDetecting(null);
  };

  return (
    <div className="space-y-3">
      <GlassPanel className="overflow-hidden p-0">
        <PageActions
          leading={
            <>
              <Key className="text-muted-foreground h-4 w-4" />
              <span className="text-sm font-medium">Providers</span>
              {linked.length > 0 && (
                <Badge variant="secondary" className="rounded-full">
                  {linked.length}
                </Badge>
              )}
            </>
          }
        >
          <PageAction icon={Plus} label="Manage providers" onClick={openAddSheet} />
        </PageActions>

        {loading ? (
          <div className="flex items-center justify-center py-10">
            <Loader2 className="text-muted-foreground h-4 w-4 animate-spin" />
          </div>
        ) : linked.length === 0 ? (
          <GlassPanelContent>
            <div className="flex flex-col items-center justify-center py-10 text-center">
              <Key className="text-muted-foreground/50 mb-3 h-7 w-7" />
              <p className="text-sm font-medium">No providers linked</p>
              <p className="text-muted-foreground mt-1 text-xs">
                Connect a provider to use its models.
              </p>
              <Button variant="secondary" size="sm" className="mt-4 h-8" onClick={openAddSheet}>
                <Plus className="mr-1.5 h-3.5 w-3.5" />
                Manage providers
              </Button>
            </div>
          </GlassPanelContent>
        ) : (
          <div>
            {linked.map((entry, index) => (
              <div key={entry.id}>
                <ProviderRow
                  entry={entry}
                  inherited={scope === "user" && entry.isGlobal}
                  onConnect={openLogin}
                  onConfigureEndpoint={() => openEndpointForm(entry.id)}
                  onDisconnect={requestDisconnect}
                  onDetect={() => void handleDetectCapabilities(entry.id)}
                  detecting={detecting === entry.id}
                />
                {index < linked.length - 1 && <Separator className="px-4" />}
              </div>
            ))}
          </div>
        )}
      </GlassPanel>

      {/* Status + discovery feedback */}
      <div className="flex flex-wrap items-center gap-3">
        {status === "success" && (
          <span className="flex items-center gap-1 text-xs text-emerald-500">
            <CheckCircle className="h-3.5 w-3.5" /> Saved
          </span>
        )}
        {status === "error" && (
          <span className="flex items-center gap-1 text-xs text-red-500">
            <AlertCircle className="h-3.5 w-3.5" /> {errorText || "Failed"}
          </span>
        )}
        {discoveryInfo?.kind === "import" && discoveryInfo.modelCount > 0 && (
          <span className="flex items-center gap-1 text-xs text-blue-500">
            {discoveryInfo.modelCount} models discovered
            {discoveryInfo.visionModels ? `, ${discoveryInfo.visionModels} with vision` : ""}
          </span>
        )}
        {discoveryInfo?.kind === "import" && discoveryInfo.error && (
          <span className="flex items-center gap-1 text-xs text-amber-500">
            <AlertCircle className="h-3.5 w-3.5" /> {discoveryInfo.error}
          </span>
        )}
        {discoveryInfo?.kind === "detect" && discoveryInfo.detected === 0 && (
          <span className="flex items-center gap-1 text-xs text-amber-500">
            <AlertCircle className="h-3.5 w-3.5" /> This endpoint says nothing about its models set
            the window and vision per model in the model list
          </span>
        )}
        {discoveryInfo?.kind === "detect" && discoveryInfo.detected > 0 && (
          <span className="flex items-center gap-1 text-xs text-emerald-500">
            <ScanEye className="h-3.5 w-3.5" />
            {discoveryInfo.detected} of {discoveryInfo.modelCount} models described
            {discoveryInfo.contextWindows > 0
              ? `, ${discoveryInfo.contextWindows} with a window`
              : ""}
            {discoveryInfo.visionModels > 0 ? `, ${discoveryInfo.visionModels} with vision` : ""}
          </span>
        )}
      </div>

      <ProviderAddSheet
        open={addOpen}
        onOpenChange={setAddOpen}
        providers={catalog}
        loading={loading}
        mode={addMode}
        endpoint={endpointDefaults}
        saving={saving}
        onConnect={handleConnect}
        onAddEndpoint={() => openEndpointForm(null)}
        onConfigureEndpoint={(entry) => openEndpointForm(entry.id)}
        onSaveEndpoint={(draft) => void handleSaveEndpoint(draft)}
        onSaveLimits={(draft) => void handleSaveLimits(draft)}
        scope={scope}
        onDisconnect={handleSheetDisconnect}
      />

      <ProviderLoginSheet
        target={loginTarget}
        loginEndpoint={endpoints.login}
        answerEndpoint={endpoints.answer}
        onClose={() => setLoginTarget(null)}
        onConnected={() => {
          void loadAll(true);
        }}
      />

      <ConfirmDialog
        open={pendingDisconnect !== null}
        title={`Unlink ${pendingDisconnect?.name ?? "this provider"}?`}
        description="Its key or sign-in is deleted, and the models it offers stop being available."
        confirmLabel="Unlink"
        busyLabel="Unlinking…"
        onOpenChange={(open) => !open && setPendingDisconnect(null)}
        onConfirm={handleDisconnect}
      />
    </div>
  );
}

/** The auth methods of a provider, as the labels the row shows. */
function methodLabel(entry: ProviderCatalogView): string {
  const oauth = entry.methods.find((method) => method.type === "oauth");
  if (oauth) return oauth.subscription ? "Subscription" : "OAuth";
  return "API key";
}

interface ProviderRowProps {
  entry: ProviderCatalogView;
  /** Reaches the caller through the admin's account: their own sign-in replaces it. */
  inherited: boolean;
  onConnect: (entry: ProviderCatalogView, authType: ProviderAuthType) => void;
  /** Saale's own endpoint is configured in the add sheet, not by signing in. */
  onConfigureEndpoint: () => void;
  onDisconnect: (provider: string) => void;
  onDetect: () => void;
  detecting: boolean;
}

function ProviderRow({
  entry,
  inherited,
  onConnect,
  onConfigureEndpoint,
  onDisconnect,
  onDetect,
  detecting,
}: ProviderRowProps) {
  // A provider Pi signs in to can be claimed with a credential of the caller's own.
  const canSignIn = inherited && !entry.custom && entry.methods.length > 0;

  return (
    <div className="group hover:bg-accent/60 flex items-center gap-3 px-4 py-3 transition-colors duration-150">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-sm font-medium">{entry.name}</span>
          {entry.custom && (
            <Badge variant="secondary" className="rounded-full px-1.5 text-[10px]">
              custom
            </Badge>
          )}
          <Badge variant="secondary" className="rounded-full px-1.5 text-[10px]">
            {inherited ? "admin account" : methodLabel(entry)}
          </Badge>
        </div>
        <span className="text-muted-foreground block truncate text-xs">
          {entry.modelCount} {entry.modelCount === 1 ? "model" : "models"}
          {entry.baseUrl ? `. ${entry.baseUrl}` : ""}
        </span>
      </div>

      {(canSignIn || !inherited) && (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={(triggerProps) => (
              <Button variant="ghost" size="icon-sm" className="shrink-0" {...triggerProps}>
                <MoreVertical className="h-3.5 w-3.5" />
                <span className="sr-only">Actions for {entry.name}</span>
              </Button>
            )}
          />
          <DropdownMenuContent align="end">
            {canSignIn && <ProviderOwnAccountItems entry={entry} onConnect={onConnect} />}
            {!inherited && (
              <>
                {entry.custom && (
                  <>
                    <DropdownMenuItem onClick={onConfigureEndpoint}>
                      <SlidersHorizontal className="mr-2 h-3.5 w-3.5" />
                      Endpoint settings
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={onDetect} disabled={detecting}>
                      {detecting ? (
                        <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <ScanEye className="mr-2 h-3.5 w-3.5" />
                      )}
                      Detect model limits
                    </DropdownMenuItem>
                  </>
                )}
                <DropdownMenuItem variant="destructive" onClick={() => onDisconnect(entry.id)}>
                  <Trash2 className="mr-2 h-3.5 w-3.5" />
                  Disconnect
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
