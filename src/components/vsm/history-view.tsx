"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { History, Radio } from "lucide-react";
import { Button } from "@/components/ui/button";
import { logTime } from "./categories";
import { EventRow } from "./event-row";
import { Timeline } from "./timeline";
import type { HistoryState, HistoryTarget } from "./use-history";

/** One old log: a timeline over the whole file, and the events around the chosen time. */
export function HistoryView({
  target,
  history,
  onOpen,
  onLive,
}: {
  target: HistoryTarget;
  history: HistoryState;
  onOpen: (file: string, at?: number) => void;
  onLive: () => void;
}) {
  const { view, progress, error, loadId, setTop, more } = history;
  const listRef = useRef<HTMLDivElement>(null);
  /** List height before newer events were added above, to keep the same events in view. */
  const heightBefore = useRef<number | null>(null);
  const [time, setTime] = useState<number | null>(null);

  // A new position: put the event at the requested time at the top.
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    heightBefore.current = null;
    const row = view?.anchor ? document.getElementById(rowId(view.anchor)) : null;
    el.scrollTop = row ? row.offsetTop - el.offsetTop : 0;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadId]);

  const newestId = view?.events[0]?.id;
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el || heightBefore.current == null) return;
    el.scrollTop += el.scrollHeight - heightBefore.current;
    heightBefore.current = null;
  }, [newestId]);

  const onScroll = () => {
    const el = listRef.current;
    if (!el || !view) return;
    const box = el.getBoundingClientRect();
    const row = document.elementFromPoint(box.left + box.width / 2, box.top + 8)?.closest<HTMLElement>("[data-start]");
    if (row) {
      setTime(+row.dataset.start!);
      setTop(+row.dataset.start!);
    }
    if (view.hasOlder && el.scrollHeight - el.scrollTop - el.clientHeight < 600) more("older");
  };

  return (
    <>
      <div className="space-y-2 border-b bg-sky-500/5 px-4 py-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <History className="size-3.5 text-sky-300" />
          <span className="min-w-0 truncate font-medium">{target.file}</span>
          {view && <span className="text-muted-foreground">{new Date(view.first).toISOString().slice(0, 10)}</span>}
          {view?.truncated && <span className="text-amber-300">Too big to open whole: this is the end of it</span>}
          <Button variant="secondary" size="sm" className="ml-auto" onClick={onLive}>
            <Radio />
            Back to live
          </Button>
        </div>
        {view && view.total > 0 && (
          <Timeline
            first={view.first}
            last={view.last}
            value={time ?? target.at ?? null}
            histogram={view.histogram}
            onSeek={(at) => {
              setTime(at);
              onOpen(target.file, at);
            }}
          />
        )}
      </div>

      <div ref={listRef} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto [overflow-anchor:none]">
        {error && <p className="p-4 text-center text-sm text-rose-300">{error}</p>}
        {!view && !error && (
          <div className="mx-auto max-w-xs p-10 text-center text-sm text-muted-foreground">
            <p>Reading log… {Math.round((progress ?? 0) * 100)}%</p>
            <div className="mt-3 h-1 overflow-hidden rounded-full bg-muted">
              <div className="h-full bg-sky-500 transition-[width]" style={{ width: `${(progress ?? 0) * 100}%` }} />
            </div>
          </div>
        )}
        {view && (
          <>
            <div className="p-3 text-center empty:hidden">
              {view.hasNewer ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    heightBefore.current = listRef.current?.scrollHeight ?? null;
                    more("newer");
                  }}
                >
                  Show newer
                </Button>
              ) : view.active ? (
                <Button variant="outline" size="sm" onClick={onLive}>
                  Back to live
                </Button>
              ) : (
                view.newer && (
                  <Button variant="outline" size="sm" onClick={() => onOpen(view.newer!, 0)}>
                    Next log: {view.newer}
                  </Button>
                )
              )}
            </div>
            {view.events.length === 0 && (
              <p className="p-6 text-center text-sm text-muted-foreground">
                {view.total ? "No events in this log match the current filters." : "There are no VSM log entries in this file."}
              </p>
            )}
            {view.events.map((e) => (
              <div key={e.id} id={rowId(e.id)} data-start={e.start}>
                <EventRow event={e} />
              </div>
            ))}
            <div className="p-3 text-center empty:hidden">
              {view.hasOlder ? (
                <Button variant="outline" size="sm" onClick={() => more("older")}>
                  Show older
                </Button>
              ) : (
                view.older && (
                  <Button variant="outline" size="sm" onClick={() => onOpen(view.older!)}>
                    Previous log: {view.older}
                  </Button>
                )
              )}
            </div>
          </>
        )}
      </div>

      <footer className="flex items-center gap-4 border-t px-4 py-1.5 text-[11px] text-muted-foreground tabular-nums">
        {view && (
          <>
            <span>
              {view.matching.toLocaleString()} matching / {view.total.toLocaleString()} events in this log
            </span>
            <span className="ml-auto">
              {logTime(view.first, false)} → {logTime(view.last, false)}
            </span>
          </>
        )}
      </footer>
    </>
  );
}

const rowId = (id: string) => `event-${id}`;
