"use client";

import { cn } from "@/lib/utils";
import type { SourceId, SourceInfo } from "@/lib/vsm/types";

const STATE: Record<SourceInfo["state"], { dot: string; text: string }> = {
  ok: { dot: "bg-emerald-500", text: "reading" },
  connecting: { dot: "bg-amber-400", text: "connecting" },
  error: { dot: "bg-rose-500", text: "retrying" },
  stopped: { dot: "bg-rose-500", text: "stopped" },
};

/** Switches between servers. Each dot shows that server's own connection, even when not selected. */
export function SourceSwitch({
  sources,
  value,
  onChange,
}: {
  sources: SourceInfo[];
  value: SourceId | null;
  onChange: (id: SourceId) => void;
}) {
  return (
    <div role="group" aria-label="Server" className="flex rounded-lg border p-0.5">
      {sources.map((s) => (
        <button
          key={s.id}
          type="button"
          aria-pressed={s.id === value}
          title={s.error ?? STATE[s.state].text}
          onClick={() => onChange(s.id)}
          className={cn(
            "flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
            s.id === value && "bg-muted text-foreground",
          )}
        >
          <span className={cn("size-1.5 rounded-full", STATE[s.state].dot)} />
          {s.label}
          <span className="sr-only">, {STATE[s.state].text}</span>
        </button>
      ))}
    </div>
  );
}
