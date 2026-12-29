import { setTimeout as sleep } from "node:timers/promises";
import { matchesQuery } from "./filter";
import { Grouper, type Group } from "./grouper";
import { EntryParser, finalizeEntry } from "./parser";
import { unclassifiedReport } from "./report";
import type { FileSource, LogFile } from "./source";
import { summarize } from "./summarize";
import type { Category, EventSummary, HistoryFile, HistoryPage } from "./types";
import { logName, PACKED_RE, unpack } from "./unpack";

/** Logs kept open per server, and for how long after they were last looked at. */
const MAX_OPEN = 2;
const IDLE_MS = 10 * 60_000;
/** Stop loading when no browser has asked about the log for this long. */
const ABANDONED_MS = 15_000;
const READ_BYTES = 1024 * 1024;
const LINES_PER_SLICE = 2000;
const PAGE = 300;
const NEWER_THAN_TARGET = 100;
const BUCKETS = 120;

export interface HistoryOptions {
  source: FileSource;
  idPrefix: string;
  /** Is this (uncompressed) name one of the logs we read? */
  accept: (name: string) => boolean;
  /** The file being followed live, which can still grow. */
  activeFile: () => string | null;
  /** Only the end of a bigger log is loaded. */
  maxBytes: number;
  /** Rest between reads, to go easy on a VSM server. */
  pauseMs: number;
}

export interface HistoryQuery {
  labels: Set<Category> | null;
  q: string;
  /** Around this log time. */
  at?: number;
  /** Older than, or newer than, this event. */
  before?: number;
  after?: number;
}

/** Old logs of one server, read on request and dropped again when nobody is looking at them. */
export class History {
  private views = new Map<string, LogView>();
  private nextView = 1;
  private timer: NodeJS.Timeout;

  constructor(private opts: HistoryOptions) {
    this.timer = setInterval(() => {
      for (const v of this.views.values()) if (Date.now() - v.usedAt > IDLE_MS) this.drop(v);
    }, 60_000);
    this.timer.unref();
  }

  /** Newest first. */
  async files(): Promise<HistoryFile[]> {
    const { source, accept, activeFile } = this.opts;
    const byLog = new Map<string, LogFile>();
    for (const f of await source.listAll()) {
      const log = logName(f.name);
      if (!accept(log)) continue;
      // Mid-rotation a log can exist both plain and compressed.
      const other = byLog.get(log);
      if (!other || (PACKED_RE.test(other.name) && !PACKED_RE.test(f.name))) byLog.set(log, f);
    }
    const active = activeFile();
    return [...byLog.entries()]
      .map(([log, f]) => ({ file: f.name, log, size: f.size, written: f.written, active: f.name === active }))
      .sort((a, b) => Number(b.active) - Number(a.active) || startOf(b) - startOf(a) || b.log.localeCompare(a.log));
  }

  /**
   * Starts loading the log if needed. `file` can be a path from files(), or a plain log name,
   * which still finds the log after it has been moved or compressed.
   */
  async page(file: string, query: HistoryQuery): Promise<HistoryPage | null> {
    const paging = query.before != null || query.after != null;
    let view = this.views.get(logName(file));
    // Report a failure once; asking again after that starts over.
    if (view?.error) {
      this.drop(view);
      if (!view.abandoned) throw view.error;
      view = undefined;
    }
    if (!view || (!paging && view.stale)) {
      const files = await this.files();
      const i = files.findIndex((f) => f.file === file || f.log === logName(file));
      if (i < 0) return null;
      view = this.views.get(files[i].log);
      // The live log may have been moved or compressed since.
      if (!view || view.file.file !== files[i].file) {
        view = new LogView(this.opts, files[i], `${this.opts.idPrefix}h${this.nextView++}-`);
        this.views.set(files[i].log, view);
      }
      view.older = files[i + 1]?.log ?? null;
      view.newer = files[i - 1]?.log ?? null;
      view.load();
    }
    view.usedAt = Date.now();
    // Most recently used last.
    this.views.delete(view.file.log);
    this.views.set(view.file.log, view);
    while (this.views.size > MAX_OPEN) this.drop(this.views.values().next().value as LogView);
    await view.settle(150);
    if (view.error) this.drop(view);
    return view.page(query);
  }

  detail(id: string): Group | undefined {
    for (const v of this.views.values()) {
      const g = v.groups.get(id);
      if (g) {
        v.usedAt = Date.now();
        return g;
      }
    }
  }

  /** Null if the log isn't open. */
  unclassified(file: string, label: string) {
    const v = this.views.get(logName(file));
    if (!v?.ready) return null;
    return unclassifiedReport([...v.groups.values()].filter((g) => g.kind === "other"), label);
  }

  dispose() {
    clearInterval(this.timer);
    for (const v of this.views.values()) this.drop(v);
  }

  private drop(v: LogView) {
    v.dropped = true;
    this.views.delete(v.file.log);
  }
}

/** One log, fully parsed. The live log can be loaded further as it grows. */
class LogView {
  readonly groups = new Map<string, Group>();
  usedAt = Date.now();
  dropped = false;
  ready = false;
  error: Error | null = null;
  /** Stopped because nobody was waiting for it. */
  abandoned = false;
  older: string | null = null;
  newer: string | null = null;

  private events: EventSummary[] = [];
  private summaries = new Map<string, EventSummary>();
  private parser: EntryParser;
  private grouper = new Grouper();
  private changed = new Set<Group>();
  private rest: Buffer = Buffer.alloc(0);
  private offset: number;
  private fileId: string | null = null;
  private progress = 0;
  private finished = false;
  private truncated = false;
  private loading: Promise<void> | null = null;
  private loadedAt = 0;

  constructor(
    private opts: HistoryOptions,
    readonly file: HistoryFile,
    idPrefix: string,
  ) {
    this.parser = new EntryParser(file.log);
    this.grouper.idPrefix = idPrefix;
    this.grouper.file = file.log;
    this.offset = PACKED_RE.test(file.file) ? 0 : Math.max(0, file.size - opts.maxBytes);
    this.truncated = this.offset > 0;
  }

  /** The live log may have grown since it was loaded. */
  get stale() {
    return !this.finished && !this.loading && Date.now() - this.loadedAt > 2000;
  }

  load() {
    if (this.loading || this.finished) return;
    this.loading = this.read()
      .catch((e) => {
        this.error = e instanceof Error ? e : new Error(String(e));
      })
      .finally(() => {
        this.loading = null;
        this.loadedAt = Date.now();
      });
  }

  /** Waits for a quick load, so small logs open without a progress bar. */
  async settle(ms: number) {
    if (this.loading) await Promise.race([this.loading, sleep(ms)]);
  }

  page({ labels, q, at, before, after }: HistoryQuery): HistoryPage {
    if (this.error) throw this.error;
    if (!this.ready) return { state: "loading", progress: this.progress };
    const counts: Partial<Record<Category, number>> = {};
    for (const e of this.events) counts[e.category] = (counts[e.category] ?? 0) + 1;

    const list = this.events.filter((e) => (!labels || labels.has(e.category)) && matchesQuery(e, q));
    let from: number;
    let to: number;
    let anchor: string | null = null;
    if (before != null) {
      to = list.findLastIndex((e) => e.seq < before) + 1;
      from = Math.max(0, to - PAGE);
    } else if (after != null) {
      from = list.findIndex((e) => e.seq > after);
      if (from < 0) from = list.length;
      to = Math.min(list.length, from + PAGE);
    } else if (at != null) {
      const i = Math.max(0, list.findLastIndex((e) => e.start <= at));
      anchor = list[i]?.id ?? null;
      to = Math.min(list.length, i + 1 + NEWER_THAN_TARGET);
      from = Math.max(0, to - PAGE);
    } else {
      to = list.length;
      from = Math.max(0, to - PAGE);
    }

    let first = Infinity;
    let last = -Infinity;
    for (const e of this.events) {
      if (e.start < first) first = e.start;
      if (e.start > last) last = e.start;
    }
    if (!this.events.length) first = last = 0;
    const histogram = new Array<number>(BUCKETS).fill(0);
    for (const e of list) histogram[Math.min(BUCKETS - 1, Math.floor(((e.start - first) / (last - first || 1)) * BUCKETS))]++;

    return {
      state: "ready",
      file: this.file.log,
      active: !this.finished,
      truncated: this.truncated,
      first,
      last,
      total: this.events.length,
      matching: list.length,
      counts,
      histogram,
      events: list.slice(from, to).reverse(),
      hasOlder: from > 0,
      hasNewer: to < list.length,
      anchor,
      older: this.older,
      newer: this.newer,
    };
  }

  private async read() {
    const { opts, file } = this;
    this.usedAt = Date.now();
    if (PACKED_RE.test(file.file)) {
      const parts: Buffer[] = [];
      for (let at = 0; ; ) {
        const chunk = await opts.source.read(file.file, at, READ_BYTES);
        if (!chunk) throw new Error("This log was moved or deleted while it was being read");
        if (chunk.size > opts.maxBytes) throw new Error("This compressed log is too large to open");
        if (!chunk.data.length) break;
        parts.push(chunk.data);
        at += chunk.data.length;
        this.progress = (at / chunk.size) * 0.5;
        await this.rested();
      }
      const text = await unpack(file.file, Buffer.concat(parts), opts.maxBytes, opts.accept);
      for (let at = 0; at < text.length; at += READ_BYTES) {
        await this.feed(text.subarray(at, at + READ_BYTES));
        this.progress = 0.5 + (at / text.length) * 0.5;
        this.checkWanted();
      }
      await this.finish();
    } else {
      // Decided before reading, so a rotation meanwhile can't cut the end off.
      const active = opts.activeFile() === file.file;
      for (;;) {
        const chunk = await opts.source.read(file.file, this.offset, READ_BYTES);
        this.fileId ??= chunk?.id ?? null;
        if (!chunk || chunk.id !== this.fileId) {
          // Fine if it rotated away after being loaded: what we have stays, the next open finds the rest.
          throw new Error("This log was moved or replaced while it was being read. Open it again.");
        }
        if (!chunk.data.length) break;
        this.offset += chunk.data.length;
        await this.feed(chunk.data);
        this.progress = this.offset / chunk.size;
        if (chunk.data.length < READ_BYTES) break;
        await this.rested();
      }
      if (!active) await this.finish();
    }
    await this.summarize();
    this.ready = true;
  }

  private async rested() {
    if (this.opts.pauseMs) await sleep(this.opts.pauseMs);
    this.checkWanted();
  }

  private checkWanted() {
    if (!this.dropped && Date.now() - this.usedAt <= ABANDONED_MS) return;
    this.abandoned = true;
    throw new Error("Loading was stopped. Open the log again.");
  }

  /** Parses in small slices so the live logs keep flowing meanwhile. */
  private async feed(data: Buffer) {
    const buf = this.rest.length ? Buffer.concat([this.rest, data]) : data;
    const end = buf.lastIndexOf(0x0a) + 1;
    this.rest = Buffer.from(buf.subarray(end));
    if (!end) return;
    const lines = buf.toString("utf8", 0, end - 1).split("\n");
    for (let i = 0; i < lines.length; i += LINES_PER_SLICE) {
      for (const e of this.parser.push(lines.slice(i, i + LINES_PER_SLICE))) this.grouper.add(finalizeEntry(e));
      this.grouper.sweep();
      this.collect();
      await breathe();
    }
  }

  private async finish() {
    if (this.rest.length) await this.feed(Buffer.from("\n"));
    for (const e of this.parser.flush()) this.grouper.add(finalizeEntry(e));
    this.grouper.closeAll();
    this.collect();
    this.finished = true;
  }

  private collect() {
    for (const g of this.grouper.drainDirty()) this.changed.add(g);
  }

  private async summarize() {
    let n = 0;
    for (const g of this.changed) {
      if (g.count === 0) {
        this.groups.delete(g.id);
        this.summaries.delete(g.id);
      } else {
        this.groups.set(g.id, g);
        this.summaries.set(g.id, summarize(g));
      }
      if (++n % 500 === 0) await breathe();
    }
    this.changed.clear();
    this.events = [...this.summaries.values()].sort((a, b) => a.seq - b.seq);
  }
}

const breathe = () => new Promise<void>((resolve) => setImmediate(resolve));

/** When the log began, from a name like "vsmStudio - 2026-01-01 [vsm1a] 06-00.log", else when it was last written. */
function startOf(f: HistoryFile) {
  const m = /(\d{4})-(\d\d)-(\d\d)(?:.*?\b(\d\d)-(\d\d)\b)?/.exec(f.log);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0)) : f.written;
}
