"use client";

import { Switch } from "@/components/ui/switch";
import { Separator } from "@/components/ui/separator";
import { ToolCategoryRow } from "@/components/shared/tool-category-row";
import { isCategoryEnabled, type ToolCategory } from "@/lib/pi/tool-categories";

/** The tool categories with a switch each, for the panels that turn them on. */
export function ToolCategoryList({
  categories,
  config,
  onToggle,
}: {
  categories: readonly ToolCategory[];
  config: Record<string, boolean | undefined>;
  onToggle: (key: ToolCategory["key"]) => void;
}) {
  return (
    <div>
      {categories.map((category, index) => (
        <div key={category.key}>
          {index > 0 && <Separator />}
          <ToolCategoryRow
            category={category}
            controls={
              <Switch
                checked={isCategoryEnabled(config, category.key)}
                onCheckedChange={() => onToggle(category.key)}
                aria-label={category.label}
              />
            }
          />
        </div>
      ))}
    </div>
  );
}
