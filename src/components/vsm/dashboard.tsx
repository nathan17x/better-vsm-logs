"use client";

import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Download, FileText, Pause, Play, Search, Settings, Trash2 } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { matchesQuery } from "@/lib/vsm/filter";
import type { Category, EventSummary } from "@/lib/vsm/types";
import { CATEGORIES, CATEGORY_ORDER, logTime } from "./categories";
import { CategoryFilter } from "./category-filter";
import { DemoBar } from "./demo-bar";
import { EventRow } from "./event-row";
import { HistoryView } from "./history-view";
import { LogFiles } from "./log-files";
import { SourceSwitch } from "./source-switch";
import { Timeline } from "./timeline";
import { useEventStream } from "./use-event-stream";
import { useHistory, type HistoryTarget } from "./use-history";

const PAGE = 300;

export function Dashboard() {
  const { events, status, connected, source: sourceId, sources, lastFile, clear, select } = useEventStream();
  const [enabled, setEnabled] = useState<Set<Category>>(
    () => new Set(CATEGORY_ORDER.filter((c) => CATEGORIES[c].defaultOn)),
  );
  const [query, setQuery] = useState("");
  const q = useDeferredValue(query.trim().toLowerCase());
  const [frozen, setFrozen] = useState<EventSummary[] | null>(null);
  const [limit, setLimit] = useState(PAGE);
  /** The old log being shown, if any. The live events keep arriving behind it. */
  const [target, setTarget] = useState<HistoryTarget | null>(null);
  const history = useHistory(target, enabled, q);
  const listRef = useRef<HTMLDivElement>(null);
  /** Scrolled away from the top since the list last resumed. */
  const away = useRef(false);

  // Pause: keep showing the list as it was; newer events wait.
  const source = frozen ?? events;

  const counts = useMemo(() => {
    const c = {} as Record<Category, number>;
    for (const e of source) if (e.entryCount > 0) c[e.category] = (c[e.category] ?? 0) + 1;
    return c;
  }, [source]);

  const visible = useMemo(() => {
    return source.filter((e) => {
      if (!enabled.has(e.category)) return false;
      // A background bucket whose only entry was lifted out into its own event.
      if (e.entryCount === 0) return false;
      return matchesQuery(e, q);
    });
  }, [source, enabled, q]);

  const waiting = frozen ? Math.max(0, events.length - frozen.length) : 0;

  // Pause while the user is scrolled down reading; getting back to the top always resumes.
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const onScroll = () => {
      if (el.scrollTop > 40) {
        away.current = true;
        setFrozen((f) => f ?? events);
      } else if (el.scrollTop <= 4 && away.current) {
        away.current = false;
        setFrozen(null);
      }
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [events, target]);

  const openLog = (file: string, at?: number) => {
    if (sourceId) setTarget({ source: sourceId, file, at });
  };
  const goLive = () => {
    setTarget(null);
    setFrozen(null);
    away.current = false;
  };
  const oldest = events.at(-1);
  const newest = events[0];

  const resume = () => {
    setFrozen(null);
    listRef.current?.scrollTo({ top: 0 });
  };

  // Both timestamps come from the server, so no clock skew and no Date.now() during render.
  const lag = status?.lastDataAt && status.lastPollAt ? status.lastPollAt - status.lastDataAt : null;

  return (
    <div className="flex h-dvh flex-col">
      {/* Header */}
      <header className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b px-4 py-2.5">
        <h1 className="font-[Helvetica_Neue,Helvetica,Arial,sans-serif] text-base font-bold tracking-tight italic">VSM Log Stream</h1>
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <span className={cn("size-2 rounded-full", connected ? "bg-emerald-500" : "bg-rose-500")} />
          {connected ? "live" : "disconnected"}
        </span>
        {sources && sources.length > 1 && (
          <SourceSwitch
            sources={sources}
            value={sourceId}
            onChange={(id) => {
              goLive();
              select(id);
            }}
          />
        )}
        {status && (
          <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground" title={status.dir}>
            <FileText className="size-3.5 shrink-0" />
            <span className="truncate">{status.file ?? status.dir}</span>
            {status.file && (
              <span className="shrink-0 tabular-nums">
                · {(status.offset / 1024 / 1024).toFixed(1)} MB read · poll {status.pollMs} ms
                {lag != null && lag > 5000 && ` · idle ${Math.round(lag / 1000)}s`}
              </span>
            )}
          </span>
        )}
        {status?.error && <span className="text-xs text-rose-400">{status.error}</span>}
        {lastFile && (
          <span className="text-xs text-amber-300">
            {lastFile.reason === "rotated" ? "log rotated" : lastFile.reason} → {lastFile.file}
          </span>
        )}
        <Link
          href="/config"
          title="Server settings"
          aria-label="Server settings"
          className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "ml-auto")}
        >
          <Settings />
        </Link>
      </header>

      {!target && sourceId === "demo" && <DemoBar />}
      {/* The demo bar has a timeline of its own. */}
      {!target && sourceId !== "demo" && status?.file && status.fileStart != null && newest && (
        <div className="border-b bg-muted/20 px-4 py-2">
          <Timeline
            first={status.fileStart}
            last={Math.max(status.fileStart, newest.end)}
            value={null}
            onSeek={(at) => openLog(status.file!, at)}
          />
        </div>
      )}

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2">
        <CategoryFilter enabled={enabled} counts={target ? (history.view?.counts ?? {}) : counts} onChange={setEnabled} />
        {sourceId && <LogFiles key={sourceId} source={sourceId} current={target?.file ?? null} onOpen={openLog} />}
        <div className="ml-auto flex items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter: MON 403B, CCU 4, panel…"
              className="h-7 w-64 pl-7 text-xs"
            />
          </div>
          {!target && (
            <Button variant={frozen ? "secondary" : "ghost"} size="sm" onClick={() => (frozen ? resume() : setFrozen(events))}>
              {frozen ? <Play /> : <Pause />}
              {frozen ? `Resume${waiting ? ` (${waiting} new)` : ""}` : "Pause"}
            </Button>
          )}
          {sourceId && (
            <a
              href={`/api/unclassified?source=${sourceId}${target ? `&file=${encodeURIComponent(target.file)}` : ""}`}
              download
              title={target ? "Download a report of the unclassified lines in this log" : "Download a report of all unclassified log lines"}
              className={buttonVariants({ variant: "ghost", size: "sm" })}
            >
              <Download />
              Export unclassified
            </a>
          )}
          {!target && (
            <Button variant="ghost" size="icon-sm" title="Clear list" onClick={() => { clear(); setFrozen(null); }}>
              <Trash2 />
            </Button>
          )}
        </div>
      </div>

      {target ? (
        <HistoryView key={target.file} target={target} history={history} onOpen={openLog} onLive={goLive} />
      ) : (
        <>
        {/* Event list */}
        {/* No scroll anchoring: near the top it would push the list down as events arrive, pausing it. */}
        <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto [overflow-anchor:none]">
          {visible.length === 0 ? (
            <div className="p-10 text-center text-sm text-muted-foreground">
              {sources?.length === 0 ? (
                <>
                  <p>No VSM servers are set up yet.</p>
                  <Link href="/config" className={cn(buttonVariants({ size: "sm" }), "mt-4")}>
                    Set up servers
                  </Link>
                </>
              ) : events.length === 0 ? (
                "Waiting for log activity…"
              ) : (
                "No events match the current filters."
              )}
            </div>
          ) : (
            <>
              {visible.slice(0, limit).map((e) => (
                <EventRow key={e.id} event={e} />
              ))}
              <div className="p-3 text-center">
                {visible.length > limit ? (
                  <Button variant="outline" size="sm" onClick={() => setLimit((l) => l + PAGE)}>
                    Show older ({visible.length - limit} more)
                  </Button>
                ) : (
                  oldest?.file && (
                    <Button variant="outline" size="sm" onClick={() => openLog(oldest.file, oldest.start)}>
                      Continue in {oldest.file}
                    </Button>
                  )
                )}
              </div>
            </>
          )}
        </div>

        <footer className="flex items-center gap-4 border-t px-4 py-1.5 text-[11px] text-muted-foreground tabular-nums">
          <span>{visible.length.toLocaleString()} shown / {source.length.toLocaleString()} events</span>
          {status && <span>{status.entriesTotal.toLocaleString()} log entries parsed</span>}
          {source[0] && <span className="ml-auto">latest {logTime(source[0].end, false)}</span>}
        </footer>
        </>
      )}
    </div>
  );
}
