"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Category, HistoryPage, SourceId } from "@/lib/vsm/types";

export interface HistoryTarget {
  source: SourceId;
  file: string;
  /** Log time to go to. The end of the log if not given. */
  at?: number;
}

type Loaded = Extract<HistoryPage, { state: "ready" }>;

/** The loaded part of an old log. */
export interface HistoryState {
  view: Loaded | null;
  /** 0–1 while the server reads the file. */
  progress: number | null;
  error: string | null;
  /** Changes when the list was replaced rather than extended, so the scroll position must be set. */
  loadId: number;
  /** Tell it which log time is at the top of the screen, to stay there when the filters change. */
  setTop: (at: number) => void;
  more: (direction: "older" | "newer") => void;
}

const POLL_MS = 400;

export function useHistory(target: HistoryTarget | null, enabled: Set<Category>, q: string): HistoryState {
  const [state, setState] = useState<{ target: HistoryTarget | null; view: Loaded | null; progress: number | null; error: string | null; loadId: number }>(
    { target: null, view: null, progress: null, error: null, loadId: 0 },
  );
  const top = useRef<{ target: HistoryTarget | null; at?: number }>({ target: null });
  const paging = useRef<AbortController | null>(null);
  const labels = [...enabled].join(",");

  useEffect(() => {
    if (!target) return;
    if (top.current.target !== target) top.current = { target, at: target.at };
    const abort = new AbortController();
    paging.current?.abort();
    paging.current = null;
    (async () => {
      for (;;) {
        const page = await load(target, labels, q, { at: top.current.at }, abort.signal);
        if (abort.signal.aborted) return;
        if (page.state === "ready") {
          setState((s) => ({ target, view: page, progress: null, error: null, loadId: s.loadId + 1 }));
          return;
        }
        setState((s) => ({ ...s, target, progress: page.progress, error: null }));
        await new Promise((r) => setTimeout(r, POLL_MS));
        if (abort.signal.aborted) return;
      }
    })().catch((e) => {
      if (!abort.signal.aborted) setState((s) => ({ ...s, target, view: null, progress: null, error: message(e) }));
    });
    return () => abort.abort();
  }, [target, labels, q]);

  const { view } = state;
  const more = useCallback(
    async (direction: "older" | "newer") => {
      const edge = direction === "older" ? view?.events.at(-1) : view?.events[0];
      if (!target || !edge || paging.current) return;
      const abort = new AbortController();
      paging.current = abort;
      try {
        const page = await load(target, labels, q, direction === "older" ? { before: edge.seq } : { after: edge.seq }, abort.signal);
        if (abort.signal.aborted || page.state !== "ready") return;
        setState((s) => {
          if (s.view !== view || !view) return s;
          const merged =
            direction === "older"
              ? { ...view, events: [...view.events, ...page.events], hasOlder: page.hasOlder }
              : { ...view, events: [...page.events, ...view.events], hasNewer: page.hasNewer };
          return { ...s, view: merged };
        });
      } catch (e) {
        if (!abort.signal.aborted) setState((s) => ({ ...s, error: message(e) }));
      } finally {
        if (paging.current === abort) paging.current = null;
      }
    },
    [target, labels, q, view],
  );
  const setTop = useCallback((at: number) => {
    top.current.at = at;
  }, []);

  // Until the first reply for a newly opened log, don't show the previous one's events.
  const current = target != null && state.target?.source === target.source && state.target.file === target.file;
  return {
    view: current ? state.view : null,
    progress: current ? state.progress : target ? 0 : null,
    error: current ? state.error : null,
    loadId: state.loadId,
    setTop,
    more,
  };
}

async function load(
  target: HistoryTarget,
  labels: string,
  q: string,
  position: { at?: number; before?: number; after?: number },
  signal: AbortSignal,
): Promise<HistoryPage> {
  const params = new URLSearchParams({ source: target.source, file: target.file, labels, q });
  for (const [k, v] of Object.entries(position)) if (v != null) params.set(k, String(v));
  const res = await fetch(`/api/history?${params}`, { signal, cache: "no-store" });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error ?? res.statusText);
  return body;
}

function message(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}
