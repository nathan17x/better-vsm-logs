"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import { logTime } from "./categories";

const DAY = 24 * 3600_000;

/** Drag, or type a time, to go to that point in a log. */
export function Timeline({
  first,
  last,
  value,
  histogram,
  onSeek,
}: {
  first: number;
  last: number;
  /** Null is live: the end. */
  value: number | null;
  histogram?: number[];
  onSeek: (at: number) => void;
}) {
  const [drag, setDrag] = useState<number | null>(null);
  const [typed, setTyped] = useState("");
  const shown = drag ?? Math.min(last, Math.max(first, value ?? last));
  const peak = Math.max(1, ...(histogram ?? []));
  const goto = parseTime(typed, first, last);

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <div className="w-[4.5rem] font-mono text-sm tabular-nums">{logTime(shown, false)}</div>
      <div className="relative min-w-64 flex-1 pt-3">
        {histogram && (
          <div className="pointer-events-none absolute inset-x-0 top-0 flex h-3 items-end gap-px opacity-60">
            {histogram.map((n, i) => (
              <span key={i} className="flex-1 rounded-t-sm bg-sky-500/50" style={{ height: n ? `${Math.max(12, (n / peak) * 100)}%` : 0 }} />
            ))}
          </div>
        )}
        <Slider
          aria-label="Time in the log"
          min={first}
          max={Math.max(first + 1, last)}
          step={1000}
          value={[shown]}
          onValueChange={(v) => setDrag(Array.isArray(v) ? v[0] : (v as number))}
          onValueCommitted={(v) => {
            setDrag(null);
            onSeek(Array.isArray(v) ? v[0] : (v as number));
          }}
        />
        <div className="mt-1 flex justify-between text-[10px] text-muted-foreground tabular-nums">
          <span>{logTime(first, false).slice(0, 5)}</span>
          <span>{logTime(last, false).slice(0, 5)}</span>
        </div>
      </div>
      <form
        className="flex items-center gap-1"
        onSubmit={(e) => {
          e.preventDefault();
          if (goto == null) return;
          onSeek(goto);
          setTyped("");
        }}
      >
        <Input
          aria-label="Go to time"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          placeholder="HH:MM"
          className="h-7 w-20 font-mono text-xs"
        />
        <Button type="submit" variant="outline" size="sm" disabled={goto == null}>
          Go
        </Button>
      </form>
    </div>
  );
}

/** "13:40" or "13:40:05" on the log's day, or the day after if the log runs past midnight. */
function parseTime(s: string, first: number, last: number) {
  const m = /^(\d{1,2}):(\d\d)(?::(\d\d))?$/.exec(s.trim());
  if (!m || +m[1] > 23 || +m[2] > 59 || +(m[3] ?? 0) > 59) return null;
  const at = Math.floor(first / DAY) * DAY + ((+m[1] * 60 + +m[2]) * 60 + +(m[3] ?? 0)) * 1000;
  return at < first && at + DAY <= last ? at + DAY : at;
}
