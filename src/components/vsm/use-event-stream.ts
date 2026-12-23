"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import type { EventSummary, SourceId, SourceInfo, TailerStatus } from "@/lib/vsm/types";

const MAX_EVENTS = 3000;
const SOURCE_KEY = "vsm-source";

export interface StreamState {
  connected: boolean;
  status: TailerStatus | null;
  /** The source being shown, and everything available to switch to (null until connected). */
  source: SourceId | null;
  sources: SourceInfo[] | null;
  /** Newest first. */
  events: EventSummary[];
  /** Bumped when the list changes; cheap memo key. */
  version: number;
  lastFile: { file: string; reason: string; at: number } | null;
}

/**
 * Subscribes to /api/stream (Server-Sent Events). Updates are coalesced into one render per
 * animation frame so a burst of log activity doesn't re-render once per event.
 */
class EventStore {
  private map = new Map<string, EventSummary>();
  private state: StreamState = { connected: false, status: null, source: null, sources: null, events: [], version: 0, lastFile: null };
  private listeners = new Set<() => void>();
  private es: EventSource | null = null;
  private frame = 0;
  private refs = 0;
  private dirty = false;
  private fileTimer: ReturnType<typeof setTimeout> | undefined;

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  get = () => this.state;

  connect() {
    if (++this.refs > 1 || this.es) return;
    this.open();
  }

  /** Show another server's events. Remembered for next time. */
  select(source: SourceId) {
    if (source === this.state.source) return;
    localStorage.setItem(SOURCE_KEY, source);
    this.es?.close();
    this.map.clear();
    this.dirty = true;
    this.patch({ source, status: null, lastFile: null });
    this.open();
  }

  private open() {
    const wanted = localStorage.getItem(SOURCE_KEY);
    const es = new EventSource(`/api/stream${wanted ? `?source=${encodeURIComponent(wanted)}` : ""}`);
    this.es = es;
    es.onopen = () => this.patch({ connected: true });
    es.onerror = () => this.patch({ connected: false });
    es.addEventListener("snapshot", (ev) => {
      const msg = JSON.parse((ev as MessageEvent).data);
      this.map.clear();
      for (const e of msg.events as EventSummary[]) this.map.set(e.id, e);
      this.dirty = true;
      this.patch({ status: msg.status, source: msg.source, sources: msg.sources, connected: true });
    });
    es.addEventListener("events", (ev) => {
      const msg = JSON.parse((ev as MessageEvent).data);
      for (const e of msg.events as EventSummary[]) this.map.set(e.id, e);
      this.dirty = true;
      this.schedule();
    });
    es.addEventListener("status", (ev) => {
      const msg = JSON.parse((ev as MessageEvent).data);
      this.patch({ status: msg.status, sources: msg.sources });
    });
    es.addEventListener("file", (ev) => {
      const msg = JSON.parse((ev as MessageEvent).data);
      this.patch({ lastFile: { file: msg.file, reason: msg.reason, at: Date.now() } });
      // Show the rotation notice briefly.
      clearTimeout(this.fileTimer);
      this.fileTimer = setTimeout(() => this.patch({ lastFile: null }), 8000);
    });
  }

  disconnect() {
    if (--this.refs > 0) return;
    this.es?.close();
    this.es = null;
  }

  clear() {
    this.map.clear();
    this.dirty = true;
    this.schedule();
  }

  private patch(p: Partial<StreamState>) {
    this.state = { ...this.state, ...p };
    this.schedule();
  }

  private schedule() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      if (this.dirty) {
        this.dirty = false;
        if (this.map.size > MAX_EVENTS) {
          const drop = [...this.map.values()].sort((a, b) => a.seq - b.seq).slice(0, this.map.size - MAX_EVENTS);
          for (const e of drop) this.map.delete(e.id);
        }
        const events = [...this.map.values()].sort((a, b) => b.seq - a.seq);
        this.state = { ...this.state, events, version: this.state.version + 1 };
      }
      for (const fn of this.listeners) fn();
    });
  }
}

let store: EventStore | null = null;
const getStore = () => (store ??= new EventStore());
const SERVER_STATE: StreamState = { connected: false, status: null, source: null, sources: null, events: [], version: 0, lastFile: null };

export function useEventStream() {
  const s = getStore();
  const connected = useRef(false);
  useEffect(() => {
    if (connected.current) return;
    connected.current = true;
    s.connect();
    return () => {
      connected.current = false;
      s.disconnect();
    };
  }, [s]);
  const state = useSyncExternalStore(s.subscribe, s.get, () => SERVER_STATE);
  return { ...state, clear: () => s.clear(), select: (id: SourceId) => s.select(id) };
}
