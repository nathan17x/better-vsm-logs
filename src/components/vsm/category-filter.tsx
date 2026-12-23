"use client";

import { ChevronDown, ListFilter } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import type { Category } from "@/lib/vsm/types";
import { CATEGORIES, CATEGORY_ORDER } from "./categories";

interface Props {
  enabled: Set<Category>;
  counts: Partial<Record<Category, number>>;
  onChange: (next: Set<Category>) => void;
}

/** Label filter: a compact dropdown with All / None and an "only" shortcut per label. */
export function CategoryFilter({ enabled, counts, onChange }: Props) {
  const all = enabled.size === CATEGORY_ORDER.length;
  const selected = CATEGORY_ORDER.filter((c) => enabled.has(c));
  const summary = all
    ? "All labels"
    : selected.length === 0
      ? "No labels"
      : selected.length === 1
        ? CATEGORIES[selected[0]].label
        : `${selected.length} of ${CATEGORY_ORDER.length} labels`;

  const toggle = (c: Category, on: boolean) => {
    const next = new Set(enabled);
    if (on) next.add(c);
    else next.delete(c);
    onChange(next);
  };

  return (
    <Popover>
      <PopoverTrigger render={<Button variant="outline" size="sm" className="gap-2" />}>
        <ListFilter />
        <span>{summary}</span>
        {!all && selected.length > 1 && (
          <span className="flex -space-x-0.5">
            {selected.slice(0, 6).map((c) => (
              <span key={c} className={cn("size-2 rounded-full ring-1 ring-background", CATEGORIES[c].accent)} />
            ))}
          </span>
        )}
        <ChevronDown className="opacity-60" />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-1.5">
        <div className="flex items-center gap-1 px-1.5 pt-0.5 pb-1.5">
          <span className="text-xs font-medium text-muted-foreground">Show labels</span>
          <Button variant="ghost" size="xs" className="ml-auto" onClick={() => onChange(new Set(CATEGORY_ORDER))}>
            All
          </Button>
          <Button variant="ghost" size="xs" onClick={() => onChange(new Set())}>
            None
          </Button>
        </div>
        <div className="grid">
          {CATEGORY_ORDER.map((c) => {
            const meta = CATEGORIES[c];
            const Icon = meta.icon;
            const on = enabled.has(c);
            return (
              <div key={c} className="group/item flex items-center gap-2 rounded-md px-1.5 hover:bg-muted/60">
                <label className="flex flex-1 cursor-pointer items-center gap-2 py-1.5 text-sm">
                  <Checkbox checked={on} onCheckedChange={(v) => toggle(c, Boolean(v))} />
                  <Icon className={cn("size-3.5", meta.text, c === "tally" && "fill-current")} />
                  <span className={cn(!on && "text-muted-foreground")}>{meta.label}</span>
                  <span className="ml-auto text-xs text-muted-foreground tabular-nums">{counts[c] ?? 0}</span>
                </label>
                <button
                  type="button"
                  onClick={() => onChange(new Set([c]))}
                  className="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground opacity-0 group-hover/item:opacity-100 hover:bg-background hover:text-foreground focus-visible:opacity-100"
                >
                  only
                </button>
              </div>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}
