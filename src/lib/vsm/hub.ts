import path from "node:path";
import { Grouper } from "./grouper";
import { EntryParser, finalizeEntry } from "./parser";
import { rawLines, summarize } from "./summarize";
import { LogTailer } from "./tailer";
import type { EventSummary, TailerStatus } from "./types";

/** Messages pushed to browsers over SSE. */
export type HubMessage =
  | { type: "snapshot"; events: EventSummary[]; status: TailerStatus }
  | { type: "events"; events: EventSummary[] }
  | { type: "status"; status: TailerStatus }
  | { type: "file"; file: string; reason: string };

type Listener = (msg: HubMessage) => void;

const FLUSH_MS = 250;
/** If the file stops growing, emit the last entry after this long. */
const QUIET_FLUSH_MS = 1500;
const SNAPSHOT_SIZE = 600;

function config() {
  const env = process.env;
  return {
    dir: path.resolve(env.VSM_LOG_DIR ?? "./demo-logs"),
    include: new RegExp(env.VSM_LOG_INCLUDE ?? "\\.log$", "i"),
    exclude: new RegExp(env.VSM_LOG_EXCLUDE ?? "\\.(configSync|secondary)\\.log$", "i"),
    pollMs: +(env.VSM_POLL_MS ?? 1000),
    backfillBytes: +(env.VSM_BACKFILL_BYTES ?? 512 * 1024),
    maxReadBytes: +(env.VSM_MAX_READ_BYTES ?? 4 * 1024 * 1024),
  };
}

class Hub {
  readonly tailer: LogTailer;
  private parser = new EntryParser();
  private grouper = new Grouper();
  private summaries = new Map<string, EventSummary>();
  private listeners = new Set<Listener>();
  private entriesTotal = 0;
  private lastEntryAt = Date.now();
  private flushTimer: NodeJS.Timeout;
  private statusTimer: NodeJS.Timeout;

  constructor() {
    this.tailer = new LogTailer(config());
    this.tailer.on("lines", (lines: string[]) => this.ingest(lines));
    this.tailer.on("file", (name: string, reason: string) => this.onFile(name, reason));
    this.flushTimer = setInterval(() => this.flush(), FLUSH_MS);
    this.statusTimer = setInterval(() => this.broadcast({ type: "status", status: this.status() }), 1000);
    this.tailer.start();
  }

  subscribe(fn: Listener) {
    this.listeners.add(fn);
    fn({ type: "snapshot", events: this.snapshot(), status: this.status() });
    return () => this.listeners.delete(fn);
  }

  snapshot(limit = SNAPSHOT_SIZE) {
    const all = [...this.summaries.values()];
    return all.slice(Math.max(0, all.length - limit));
  }

  detail(id: string) {
    const g = this.grouper.get(id);
    if (!g) return null;
    return { summary: summarize(g), lines: rawLines(g).map((l) => l.text), truncated: g.count > g.entries.length };
  }

  status(): TailerStatus {
    const t = this.tailer;
    return {
      dir: t.opts.dir,
      file: t.file,
      offset: t.offset,
      size: t.size,
      lastPollAt: t.lastPollAt,
      lastDataAt: t.lastDataAt,
      error: t.error,
      bytesTotal: t.bytesTotal,
      entriesTotal: this.entriesTotal,
      pollMs: t.opts.pollMs,
    };
  }

  private ingest(lines: string[]) {
    for (const e of this.parser.push(lines)) {
      this.grouper.add(finalizeEntry(e));
      this.entriesTotal++;
    }
    this.lastEntryAt = Date.now();
  }

  private onFile(name: string, reason: string) {
    // New file: finish everything from the old one so events never straddle files.
    for (const e of this.parser.flush()) this.grouper.add(finalizeEntry(e));
    this.grouper.closeAll();
    this.parser.resetForFile(name);
    this.grouper.file = name;
    this.flush();
    this.broadcast({ type: "file", file: name, reason });
  }

  private flush() {
    const quietFor = Date.now() - this.lastEntryAt;
    if (quietFor > QUIET_FLUSH_MS && this.parser.hasPending()) {
      for (const e of this.parser.flush()) {
        this.grouper.add(finalizeEntry(e));
        this.entriesTotal++;
      }
    }
    // When the file is quiet, let log time "advance" with the wall clock so events close.
    this.grouper.sweep(quietFor > QUIET_FLUSH_MS ? quietFor : 0);
    const dirty = this.grouper.drainDirty();
    if (!dirty.length) return;
    const events: EventSummary[] = [];
    for (const g of dirty) {
      // Background buckets that lost their only entry to a promotion.
      if (g.count === 0) {
        this.summaries.delete(g.id);
        continue;
      }
      const s = summarize(g);
      this.summaries.set(g.id, s);
      events.push(s);
    }
    // Keep the summary mirror in step with the grouper's ring buffer.
    for (const id of this.summaries.keys()) {
      if (this.summaries.size <= 4000) break;
      this.summaries.delete(id);
    }
    if (events.length) this.broadcast({ type: "events", events });
  }

  private broadcast(msg: HubMessage) {
    for (const fn of this.listeners) {
      try {
        fn(msg);
      } catch {
        this.listeners.delete(fn);
      }
    }
  }

  dispose() {
    this.tailer.stop();
    clearInterval(this.flushTimer);
    clearInterval(this.statusTimer);
  }
}

// One hub per server process (survives dev hot reloads).
const g = globalThis as unknown as { __vsmHub?: Hub };

export function getHub(): Hub {
  if (!g.__vsmHub) g.__vsmHub = new Hub();
  return g.__vsmHub;
}
