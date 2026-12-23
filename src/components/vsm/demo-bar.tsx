"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FastForward, Pause, Play, Rewind, SkipBack, SkipForward } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

interface DemoState {
  playing: boolean;
  ended: boolean;
  speed: number;
  speeds: number[];
  clock: number;
  clockText: string;
  first: number;
  last: number;
  day: string;
  file: string | null;
  source: string;
}

/** Controls for demo/streamer.mjs (proxied through /api/demo). Hidden when the streamer isn't running. */
export function DemoBar() {
  const [state, setState] = useState<DemoState | null>(null);
  const [offline, setOffline] = useState(false);
  const [hist, setHist] = useState<number[] | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const [goto, setGoto] = useState("");
  const busy = useRef(false);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/demo/state", { cache: "no-store" });
      if (!res.ok) throw new Error();
      setState(await res.json());
      setOffline(false);
    } catch {
      setOffline(true);
    }
  }, []);

  useEffect(() => {
    const first = setTimeout(refresh, 0);
    const t = setInterval(refresh, 500);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [refresh]);

  useEffect(() => {
    if (!state || hist) return;
    fetch("/api/demo/histogram")
      .then((r) => r.json())
      .then((h) => setHist(h.counts))
      .catch(() => {});
  }, [state, hist]);

  const control = useCallback(
    async (action: string, value?: unknown) => {
      if (busy.current) return;
      busy.current = true;
      try {
        const res = await fetch("/api/demo/control", { method: "POST", body: JSON.stringify({ action, value }) });
        if (res.ok) setState(await res.json());
      } finally {
        busy.current = false;
      }
    },
    [],
  );

  const bars = useMemo(() => {
    if (!hist) return null;
    // Downsample to ~240 bars, log-scaled so quiet periods are still visible.
    const n = Math.min(240, hist.length);
    const per = hist.length / n;
    const vals = Array.from({ length: n }, (_, i) => {
      let s = 0;
      for (let j = Math.floor(i * per); j < Math.floor((i + 1) * per); j++) s += hist[j];
      return Math.log1p(s);
    });
    const max = Math.max(...vals, 1);
    return vals.map((v) => v / max);
  }, [hist]);

  if (offline && !state) {
    return (
      <div className="border-b px-4 py-2 text-xs text-muted-foreground">
        Demo streamer not running — start it with <code className="rounded bg-muted px-1">pnpm demo</code> to replay the sample log.
      </div>
    );
  }
  if (!state) return null;

  const value = drag ?? state.clock;
  const span = state.last - state.first;
  const pct = ((value - state.first) / span) * 100;

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b bg-muted/20 px-4 py-2">
      <div className="flex items-center gap-1">
        <span className="mr-2 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-amber-300 uppercase ring-1 ring-amber-500/30">
          demo
        </span>
        <Button variant="ghost" size="icon-sm" title="Back 10 minutes" onClick={() => control("skip", -600)}>
          <Rewind />
        </Button>
        <Button variant="ghost" size="icon-sm" title="Back 1 minute" onClick={() => control("skip", -60)}>
          <SkipBack />
        </Button>
        <Button variant="secondary" size="icon-sm" title={state.playing ? "Pause" : "Play"} onClick={() => control("toggle")}>
          {state.playing ? <Pause /> : <Play />}
        </Button>
        <Button variant="ghost" size="icon-sm" title="Forward 1 minute" onClick={() => control("skip", 60)}>
          <SkipForward />
        </Button>
        <Button variant="ghost" size="icon-sm" title="Forward 10 minutes" onClick={() => control("skip", 600)}>
          <FastForward />
        </Button>
        <Select value={String(state.speed)} onValueChange={(v) => control("speed", Number(v))}>
          <SelectTrigger size="sm" className="ml-1 w-20">
            <SelectValue>{(v: string) => `×${v}`}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {state.speeds.map((s) => (
              <SelectItem key={s} value={String(s)}>
                ×{s}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="font-mono text-sm tabular-nums">{fmt(value)}</div>

      <div className="relative min-w-64 flex-1">
        {bars && (
          <div className="pointer-events-none absolute inset-x-0 -top-3 flex h-3 items-end gap-px opacity-60">
            {bars.map((b, i) => (
              <span key={i} className="flex-1 rounded-t-sm bg-sky-500/50" style={{ height: `${Math.max(4, b * 100)}%` }} />
            ))}
          </div>
        )}
        <Slider
          min={state.first}
          max={state.last}
          step={1000}
          value={[value]}
          onValueChange={(v) => setDrag(Array.isArray(v) ? v[0] : (v as number))}
          onValueCommitted={(v) => {
            const ms = Array.isArray(v) ? v[0] : (v as number);
            setDrag(null);
            control("seek", ms);
          }}
        />
        <div className="mt-1 flex justify-between text-[10px] text-muted-foreground tabular-nums">
          <span>{fmt(state.first).slice(0, 5)}</span>
          <span className="truncate px-2">
            {state.source} · {pct.toFixed(0)}%
          </span>
          <span>{fmt(state.last).slice(0, 5)}</span>
        </div>
      </div>

      <form
        className="flex items-center gap-1"
        onSubmit={(e) => {
          e.preventDefault();
          if (goto.trim()) control("seek", goto.trim());
          setGoto("");
        }}
      >
        <Input value={goto} onChange={(e) => setGoto(e.target.value)} placeholder="HH:MM" className="h-7 w-20 font-mono text-xs" />
        <Button type="submit" variant="outline" size="sm">
          Go
        </Button>
      </form>
    </div>
  );
}

function fmt(ms: number) {
  const p = (n: number) => String(Math.floor(n)).padStart(2, "0");
  return `${p(ms / 3_600_000)}:${p((ms / 60_000) % 60)}:${p((ms / 1000) % 60)}`;
}
