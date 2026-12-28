"use client";

import { useEffect, useState, useMemo, useRef } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Brain, Eye, Loader2, Search, Sparkles, ChevronDown, Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { fetchModelList } from "@/lib/model-list-cache";
import { useModelThinkingLevels } from "@/hooks/use-thinking-levels";
import { THINKING_LEVEL_OPTIONS, thinkingLevelOptionsFor } from "@/lib/pi/thinking-levels";

export interface ModelInfo {
  id: string;
  name: string;
  provider: string;
  providerName: string;
  reasoning: boolean | undefined;
  /** Whether this model accepts image input (images are dropped otherwise). */
  vision: boolean | undefined;
  contextWindow: number | undefined;
}

/** One entry of either list: a chat model, or a decision model. */
type PickerEntry = {
  id: string;
  name: string;
  reasoning?: boolean;
  vision?: boolean;
  contextWindow?: number;
};

interface ModelsApiResponse {
  models: Record<
    string,
    Array<{
      id: string;
      name: string;
      reasoning?: boolean;
      vision?: boolean;
      contextWindow?: number;
    }>
  >;
  /** Decision models, which never appear among the chat models. */
  classifiers?: Record<string, Array<{ id: string; name: string }>>;
  /** Image models, likewise kept apart from the chat models. */
  imageModels?: Record<string, Array<{ id: string; name: string }>>;
  providers?: Array<{ id: string; name: string }>;
}

interface ModelPickerProps {
  /** Selected value in "provider/modelId" format */
  value: string;
  /** Callback with new value in "provider/modelId" format */
  onChange: (value: string) => void;
  /** Optional class for the trigger's inner span (the visual control) */
  className?: string;
  /** Optional class for the trigger button itself, e.g. to size it in a layout. */
  triggerClassName?: string;
  /** Placeholder when no model is selected */
  placeholder?: string;
  /**
   * Model applied while nothing is picked (the chat default), as
   * "provider/modelId". The trigger names it, so the header says what answers.
   */
  fallback?: string;
  /** Whether to show the trigger as compact (icon + name only) */
  compact?: boolean;
  /**
   * The trigger keeps its icon alone while the toolbar is narrow. Needs a
   * `@container` ancestor.
   */
  hideLabelWhenNarrow?: boolean;
  /**
   * Where the list comes from. The admin pages pick from the instance's
   * providers, which the user endpoint does not serve.
   */
  endpoint?: string;
  /**
   * Which models to offer: a chat model answers, a classifier judges typed
   * questions (the approval decision model), an image model renders pictures.
   */
  type?: "chat" | "classifier" | "image";
  /**
   * Offer a Default row that clears the pick, so what Settings names answers.
   * Picking it calls onChange("").
   */
  allowDefault?: boolean;
  /**
   * The session's thinking level, with a setter: a reasoning model's effort
   * label beside its name opens a dialog to change it. Without both, rows
   * pick the model only. Only the chat header passes these.
   */
  thinkingLevel?: string | undefined;
  onThinkingChange?: ((value: string) => void) | undefined;
}

/** The list one picker type offers, out of what the models API returns. */
function listFor(
  data: ModelsApiResponse,
  type: "chat" | "classifier" | "image",
): Record<string, PickerEntry[]> {
  if (type === "classifier") return data.classifiers ?? {};
  if (type === "image") return data.imageModels ?? {};
  return data.models ?? {};
}

/**
 * Shared model picker component.
 * - Fetches enabled models from /api/providers/models
 * - Groups by provider
 * - Built-in search
 * - Keyboard navigation
 * - Used everywhere a model needs to be selected
 */
export function ModelPicker({
  value,
  onChange,
  className,
  placeholder = "Select model",
  fallback,
  compact = false,
  hideLabelWhenNarrow = false,
  endpoint = "/api/providers/models",
  type = "chat",
  allowDefault = false,
  triggerClassName,
  thinkingLevel,
  onThinkingChange,
}: ModelPickerProps) {
  const [open, setOpen] = useState(false);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [highlightIndex, setHighlightIndex] = useState(-1);
  const [pendingModel, setPendingModel] = useState<ModelInfo | null>(null);
  const [draftLevel, setDraftLevel] = useState<string>(thinkingLevel ?? "default");
  const searchInputRef = useRef<HTMLInputElement>(null);
  const thinking = useModelThinkingLevels(pendingModel?.provider, pendingModel?.id, draftLevel);

  useEffect(() => {
    fetchModelList<ModelsApiResponse>(endpoint)
      .then((data) => {
        const all: ModelInfo[] = [];
        // Only a chat model carries the badges: a classifier neither reasons
        // before answering nor reads images, and an image model renders.
        const groups: Record<string, PickerEntry[]> = listFor(data, type);
        for (const [provider, modelsList] of Object.entries(groups)) {
          const providerName =
            (data.providers ?? []).find((p) => p.id === provider)?.name ?? provider;
          for (const m of modelsList) {
            all.push({
              id: m.id,
              name: m.name,
              provider,
              providerName,
              reasoning: m.reasoning,
              vision: m.vision,
              contextWindow: m.contextWindow,
            });
          }
        }
        setModels(all);
        setLoading(false);
      })
      .catch((err) => {
        console.error("Failed to load the models for the picker:", err);
        setLoading(false);
      });
  }, [endpoint, type]);

  // Reset search and highlight when opening
  useEffect(() => {
    if (open) {
      setSearch("");
      setHighlightIndex(-1);
      // Focus search input after a tick for the popover to render
      setTimeout(() => searchInputRef.current?.focus(), 50);
    }
  }, [open]);

  // Group by provider
  const grouped = useMemo(() => {
    const groups: Record<string, ModelInfo[]> = {};
    for (const m of models) {
      if (!groups[m.provider]) groups[m.provider] = [];
      groups[m.provider]!.push(m);
    }
    return groups;
  }, [models]);

  // Filter by search
  const filteredGroups = useMemo(() => {
    if (!search.trim()) return grouped;
    const q = search.toLowerCase();
    const result: Record<string, ModelInfo[]> = {};
    for (const [provider, providerModels] of Object.entries(grouped)) {
      const filtered = providerModels.filter(
        (m) =>
          m.name.toLowerCase().includes(q) ||
          provider.toLowerCase().includes(q) ||
          m.providerName.toLowerCase().includes(q),
      );
      if (filtered.length > 0) {
        result[provider] = filtered;
      }
    }
    return result;
  }, [grouped, search]);

  // Flat list for keyboard navigation. The Default row leads it; a null model
  // is the row that clears the pick.
  const flatList = useMemo(() => {
    const items: Array<{ model: ModelInfo | null }> = allowDefault ? [{ model: null }] : [];
    for (const providerModels of Object.values(filteredGroups)) {
      for (const m of providerModels) {
        items.push({ model: m });
      }
    }
    return items;
  }, [filteredGroups, allowDefault]);

  const selected = models.find((m) => `${m.provider}/${m.id}` === value);
  // A picked model the listing no longer serves still reads as picked: the
  // setting is live, and the placeholder would claim nothing is.
  const pickedLabel = selected?.name ?? (value ? value.slice(value.indexOf("/") + 1) : null);
  // The fallback can be missing from the list (a disabled model, a provider the
  // user has no key for), so the reference itself stands in for its name.
  const fallbackModel = fallback
    ? models.find((m) => `${m.provider}/${m.id}` === fallback)
    : undefined;
  const fallbackLabel = fallback
    ? (fallbackModel?.name ?? fallback.slice(fallback.indexOf("/") + 1))
    : null;

  const handleSelect = (modelValue: string) => {
    onChange(modelValue);
    setOpen(false);
  };

  // The effort label picks the model too, so changing effort from the list
  // never leaves the session on the old model.
  const openEffortDialog = (model: ModelInfo) => {
    setPendingModel(model);
    setDraftLevel(thinkingLevel ?? "default");
    setOpen(false);
  };

  const applyEffort = () => {
    if (!pendingModel) return;
    const modelValue = `${pendingModel.provider}/${pendingModel.id}`;
    if (modelValue !== value) onChange(modelValue);
    if (draftLevel !== thinkingLevel) onThinkingChange?.(draftLevel);
    setPendingModel(null);
  };

  const effortOptions = thinkingLevelOptionsFor(thinking.levels);
  const effortLabel = (id: string) => THINKING_LEVEL_OPTIONS.find((l) => l.id === id)?.label ?? id;
  // "default" is Saale's "no opinion": the model keeps its own effort.
  const isDefaultEffort = (id: string) => id === "default" || id === "";

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlightIndex((prev) => Math.min(prev + 1, flatList.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlightIndex((prev) => Math.max(prev - 1, 0));
    } else if (e.key === "Enter" && highlightIndex >= 0 && flatList[highlightIndex]) {
      e.preventDefault();
      const item = flatList[highlightIndex]!;
      handleSelect(item.model ? `${item.model.provider}/${item.model.id}` : "");
    }
  };

  const totalFiltered = flatList.length - (allowDefault ? 1 : 0);
  const hasResults = totalFiltered > 0;

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        {/*
        PopoverTrigger renders as <button>. Never nest a <Button> (also <button>)
        inside it. use a styled <span> instead to avoid hydration errors.
      */}
        <PopoverTrigger
          className={triggerClassName}
          aria-label={`Model: ${loading ? "loading" : (pickedLabel ?? fallbackLabel ?? placeholder)}`}
        >
          <span
            className={cn(
              "hover:bg-accent/60 inline-flex max-w-full items-center text-sm font-medium transition-colors",
              hideLabelWhenNarrow
                ? "h-8 w-8 justify-center px-0 @[30rem]:h-7 @[30rem]:w-auto @[30rem]:justify-start @[30rem]:gap-1.5 @[30rem]:px-2"
                : "h-7 gap-1.5 px-2",
              compact ? "min-w-0" : "",
              className,
            )}
            title={pickedLabel ?? (fallbackLabel ? `Default: ${fallbackLabel}` : undefined)}
          >
            {loading ? (
              <Loader2 className="text-muted-foreground animate-shrink h-3.5 w-3.5" />
            ) : (
              <Brain className="text-muted-foreground h-3.5 w-3.5 shrink-0" />
            )}
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-left text-sm",
                hideLabelWhenNarrow && "hidden @[30rem]:block",
              )}
            >
              {loading ? "Loading..." : (pickedLabel ?? fallbackLabel ?? placeholder)}
            </span>
            <ChevronDown
              className={cn(
                "text-muted-foreground h-4 w-4 shrink-0",
                hideLabelWhenNarrow && "hidden @[30rem]:block",
              )}
            />
          </span>
        </PopoverTrigger>

        <PopoverContent className="w-[300px] gap-0 p-0 sm:w-[380px]" align="start">
          {/* Search */}
          <div className="p-2 pb-1">
            <div className="relative">
              <Search className="text-muted-foreground absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2" />
              <Input
                ref={searchInputRef}
                type="text"
                placeholder="Search models..."
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setHighlightIndex(-1);
                }}
                onKeyDown={handleKeyDown}
                className="h-8 pl-8 text-sm"
              />
            </div>
          </div>

          <Separator />

          {/* Model list */}
          <ScrollArea className="max-h-[340px]">
            <div className="p-1" onKeyDown={handleKeyDown}>
              {loading ? (
                <div className="flex items-center justify-center py-8">
                  <Loader2 className="text-muted-foreground h-4 w-4 animate-spin" />
                </div>
              ) : !hasResults && search ? (
                <div className="py-8 text-center">
                  <p className="text-muted-foreground text-sm">No models found</p>
                </div>
              ) : !hasResults && type === "classifier" ? (
                <div className="py-8 text-center">
                  <p className="text-muted-foreground text-sm">No decision models</p>
                  <p className="text-muted-foreground mt-1 text-xs">
                    Add a llama.cpp endpoint that serves one
                  </p>
                </div>
              ) : !hasResults && type === "image" ? (
                <div className="py-8 text-center">
                  <p className="text-muted-foreground text-sm">No image models</p>
                  <p className="text-muted-foreground mt-1 text-xs">
                    Connect OpenRouter, or mark one of your own endpoint&apos;s models as an image
                    model
                  </p>
                </div>
              ) : !hasResults ? (
                <div className="py-8 text-center">
                  <p className="text-muted-foreground text-sm">No models available</p>
                  <p className="text-muted-foreground mt-1 text-xs">Add an API key in Settings</p>
                </div>
              ) : (
                <>
                  {allowDefault && (
                    <>
                      <button
                        className={cn(
                          "flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors",
                          highlightIndex === 0 ? "bg-accent" : "hover:bg-accent/60",
                          !value && "bg-primary/10",
                        )}
                        onClick={() => handleSelect("")}
                        onMouseEnter={() => setHighlightIndex(0)}
                      >
                        <div className="flex h-4 w-4 shrink-0 items-center justify-center">
                          {!value && <Check className="text-primary h-3.5 w-3.5" />}
                        </div>
                        <div className="flex min-w-0 flex-1 items-center gap-1.5">
                          <span className={cn("shrink-0 text-sm", !value && "font-medium")}>
                            Default
                          </span>
                          <span
                            className="text-muted-foreground min-w-0 truncate text-xs"
                            title={fallbackLabel ?? undefined}
                          >
                            {fallbackLabel ?? "no model set in Settings"}
                          </span>
                        </div>
                      </button>
                      <Separator className="mx-1 my-1" />
                    </>
                  )}
                  {Object.entries(filteredGroups).map(([providerKey, providerModels]) => (
                    <div key={providerKey}>
                      {/* stays in view while the provider's own models scroll */}
                      <div className="bg-popover sticky top-0 z-10 px-2.5 py-1.5">
                        <span className="console-label">
                          {providerModels[0]?.providerName ?? providerKey}
                        </span>
                      </div>

                      {providerModels.map((model) => {
                        const modelValue = `${model.provider}/${model.id}`;
                        const isSelected = modelValue === value;
                        // The Default row already names it when the picker offers one.
                        const isFallback = !allowDefault && !value && modelValue === fallback;
                        const flatIndex = flatList.findIndex(
                          (item) =>
                            item.model !== null &&
                            item.model.id === model.id &&
                            item.model.provider === model.provider,
                        );
                        const isHighlighted = flatIndex === highlightIndex;

                        return (
                          <button
                            key={model.id}
                            className={cn(
                              "flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors",
                              isHighlighted ? "bg-accent" : "hover:bg-accent/60",
                              isSelected && "bg-primary/10",
                            )}
                            onClick={() => handleSelect(modelValue)}
                            onMouseEnter={() => setHighlightIndex(flatIndex)}
                          >
                            {/* Check indicator */}
                            <div className="flex h-4 w-4 shrink-0 items-center justify-center">
                              {isSelected && <Check className="text-primary h-3.5 w-3.5" />}
                            </div>

                            {/* the group label already names the provider */}
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={cn(
                                    "line-clamp-2 min-w-0 flex-1 text-sm break-words",
                                    isSelected && "font-medium",
                                  )}
                                  title={model.name}
                                >
                                  {model.name}
                                </span>
                                {/* The sparkle is the effort button at the model's own
                                    level; a chosen level names itself beside it. */}
                                {model.reasoning &&
                                  (type === "chat" &&
                                  thinkingLevel !== undefined &&
                                  onThinkingChange ? (
                                    // A styled span, never a nested button: the row
                                    // is the button. Clicking picks the effort, and
                                    // the model with it when it is not picked yet.
                                    <span
                                      className="text-muted-foreground hover:text-foreground hover:bg-muted inline-flex shrink-0 cursor-pointer items-center gap-1 rounded px-1 text-xs"
                                      title="Change thinking effort"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        openEffortDialog(model);
                                      }}
                                    >
                                      <Sparkles className="h-3 w-3 shrink-0" />
                                      {!isDefaultEffort(thinkingLevel) && (
                                        <span>{effortLabel(thinkingLevel)}</span>
                                      )}
                                    </span>
                                  ) : (
                                    <Sparkles className="text-muted-foreground h-3 w-3 shrink-0" />
                                  ))}
                                {model.vision && (
                                  <span title="Accepts image input">
                                    <Eye className="text-muted-foreground h-3 w-3 shrink-0" />
                                  </span>
                                )}
                                {isFallback && (
                                  <span className="text-muted-foreground shrink-0 text-xs">
                                    default
                                  </span>
                                )}
                              </div>
                            </div>
                          </button>
                        );
                      })}

                      {/* Separator between providers */}
                      {Object.keys(filteredGroups).indexOf(providerKey) <
                        Object.keys(filteredGroups).length - 1 && (
                        <Separator className="mx-1 my-1" />
                      )}
                    </div>
                  ))}
                </>
              )}
            </div>
          </ScrollArea>

          {/* Footer */}
          {hasResults && (
            <>
              <Separator />
              <div className="px-3 py-1.5">
                <span className="text-muted-foreground text-[11px]">
                  {totalFiltered}{" "}
                  {type === "classifier" ? "decision " : type === "image" ? "image " : ""}model
                  {totalFiltered !== 1 ? "s" : ""} available
                </span>
              </div>
            </>
          )}
        </PopoverContent>
      </Popover>

      <Dialog open={pendingModel !== null} onOpenChange={(next) => !next && setPendingModel(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Thinking effort</DialogTitle>
            <DialogDescription>{pendingModel?.name}</DialogDescription>
          </DialogHeader>
          <SegmentedControl
            label="Thinking effort"
            value={draftLevel}
            options={effortOptions.map((level) => ({
              value: level.id,
              label: level.label,
              title: level.description,
            }))}
            onChange={setDraftLevel}
            wrap
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setPendingModel(null)}>
              Cancel
            </Button>
            <Button onClick={applyEffort}>Apply</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
