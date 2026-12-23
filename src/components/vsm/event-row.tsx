"use client";

import { memo, useEffect, useState } from "react";
import { ChevronRight, GitMerge, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import type { EventSummary, RouteChange } from "@/lib/vsm/types";
import { CATEGORIES, duration, logTime } from "./categories";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

export const EventRow = memo(function EventRow({ event }: { event: EventSummary }) {
  const [open, setOpen] = useState(false);
  const meta = CATEGORIES[event.category];
  const Icon = meta.icon;
  const green = event.category === "tally" && /^green/i.test(event.title);

  return (
    <div className={cn("group/row relative border-b border-border/60", open && "bg-muted/30")}>
      <span className={cn("absolute inset-y-0 left-0 w-1", green ? "bg-emerald-500" : meta.accent, event.ambient && "opacity-50")} />
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-start gap-3 py-2 pr-3 pl-4 text-left hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:outline-none"
      >
        <ChevronRight className={cn("mt-1 size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
        <span className="mt-0.5 w-[6.5rem] shrink-0 font-mono text-xs text-muted-foreground tabular-nums">{logTime(event.start)}</span>
        <Icon
          className={cn("mt-0.5 size-4 shrink-0", green ? "text-emerald-400" : meta.text, event.category === "tally" && "fill-current")}
        />
        <span className="min-w-0 flex-1 font-mono">
          {event.routeLabel && event.routes[0] ? (
            <RouteLine
              label={event.routeLabel}
              route={event.routes[0]}
              more={event.routes.length - 1}
              className="text-sm font-medium"
            />
          ) : (
            <span className={cn("block truncate text-sm font-medium", event.ambient && "font-normal text-muted-foreground")}>
              {event.title}
            </span>
          )}
          {event.subtitle && <span className="block truncate text-xs text-muted-foreground">{event.subtitle}</span>}
        </span>
        <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
          {event.hasError && (
            <span className="rounded px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-rose-300 uppercase ring-1 ring-rose-500/40">
              error
            </span>
          )}
          {event.untangled && (
            <Tooltip>
              <TooltipTrigger render={<span className="flex items-center gap-1 text-fuchsia-300/80" />}>
                <GitMerge className="size-3.5" />
              </TooltipTrigger>
              <TooltipContent>Lines were interleaved with another event happening at the same time and have been separated</TooltipContent>
            </Tooltip>
          )}
          {event.open && (
            <span className="relative flex size-2">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-75" />
              <span className="relative inline-flex size-2 rounded-full bg-emerald-500" />
            </span>
          )}
          <span className="w-16 text-right tabular-nums">{event.lineCount} lines</span>
          <span className="hidden w-14 text-right tabular-nums sm:inline">{duration(event.end - event.start)}</span>
        </span>
      </button>
      {open && <EventDetail event={event} />}
    </div>
  );
});

function EventDetail({ event }: { event: EventSummary }) {
  const [lines, setLines] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showRaw, setShowRaw] = useState(true);

  // Refetch while the event is still growing.
  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/events/${event.id}`);
        const body = await res.json();
        if (cancelled) return;
        if (!res.ok) setError(body.error ?? res.statusText);
        else setLines(body.lines);
      } catch (e) {
        if (!cancelled) setError(String(e));
      }
    }, lines ? 300 : 0);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [event.id, event.rev]);

  return (
    <div className="space-y-3 pr-3 pb-3 pl-[2.25rem]">
      {event.details.length > 0 && (
        <ul className="grid gap-0.5 text-sm">
          {event.details.map((d, i) => (
            <li key={i} className={cn("font-mono text-xs", d.startsWith("✕") ? "text-rose-300" : "text-foreground/85")}>
              {d}
            </li>
          ))}
        </ul>
      )}
      {event.routes.length > 0 && (
        <div className="grid gap-0.5 font-mono text-xs text-foreground/85">
          {event.routes.map((r, i) => (
            <RouteLine key={i} route={r} />
          ))}
        </div>
      )}
      <div className="flex items-center gap-3 text-xs text-muted-foreground">
        <span>
          {event.entryCount} entries · {event.lineCount} lines · {logTime(event.start)} → {logTime(event.end)}
        </span>
        {event.file && <span className="truncate">· {event.file}</span>}
        <button type="button" className="ml-auto underline-offset-2 hover:underline" onClick={() => setShowRaw((s) => !s)}>
          {showRaw ? "hide" : "show"} raw log
        </button>
      </div>
      {showRaw && (
        <div className="max-h-[28rem] overflow-auto rounded-md border bg-black/40 p-3">
          {error ? (
            <p className="text-xs text-rose-300">{error}</p>
          ) : !lines ? (
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
          ) : (
            <pre className="font-mono text-[11px] leading-[1.45] whitespace-pre">
              {lines.map((l, i) => (
                <div key={i} className={lineClass(l)}>
                  {l || " "}
                </div>
              ))}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

/** "label source → target" on one line; long lines truncate, hover for the full route. */
function RouteLine({
  route,
  label,
  more = 0,
  className,
}: {
  route: RouteChange;
  label?: string;
  more?: number;
  className?: string;
}) {
  return (
    <span className={cn("block truncate", className)} title={`${route.source} → ${route.dest}`}>
      {label && <span className="text-muted-foreground">{label} </span>}
      {route.source}
      <span className="mx-1.5 text-muted-foreground">→</span>
      {route.dest}
      {more > 0 && <span className="ml-2 font-normal text-muted-foreground">+{more} more</span>}
    </span>
  );
}

function lineClass(l: string) {
  if (l.startsWith("@") || l.startsWith("===")) return "text-foreground";
  const t = l.trimStart();
  if (t.startsWith(">>")) return "text-sky-300";
  if (t.startsWith("<<") || t.startsWith("<>")) return "text-teal-300/80";
  if (t.startsWith("=")) return "text-muted-foreground/60";
  if (t.startsWith("(") && t.includes("' ")) return "text-amber-200/90";
  return "text-muted-foreground";
}
