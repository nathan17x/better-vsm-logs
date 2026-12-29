import { existsSync } from "node:fs";
import path from "node:path";
import { loadConfig, type Config } from "./config";
import { Grouper } from "./grouper";
import { History } from "./history";
import { EntryParser, finalizeEntry } from "./parser";
import { unclassifiedReport } from "./report";
import { rawLines, summarize } from "./summarize";
import { LocalFileSource, SmbFileSource, type FileSource } from "./source";
import { LogTailer, type TailerOptions } from "./tailer";
import { SERVER_IDS, type EventSummary, type SourceId, type SourceInfo, type TailerStatus } from "./types";

/** Messages pushed to browsers over SSE. */
export type HubMessage =
  | { type: "snapshot"; source: SourceId | null; events: EventSummary[]; status: TailerStatus | null; sources: SourceInfo[] }
  | { type: "events"; events: EventSummary[] }
  | { type: "status"; status: TailerStatus; sources: SourceInfo[] }
  | { type: "file"; file: string; reason: string };

type Listener = (msg: HubMessage) => void;

const FLUSH_MS = 250;
/** If the file stops growing, emit the last entry after this long. */
const QUIET_FLUSH_MS = 1500;
const SNAPSHOT_SIZE = 600;

const env = process.env;
/** Old logs bigger than this are opened from this many bytes before their end. */
const HISTORY_MAX_BYTES = +(env.VSM_HISTORY_MAX_BYTES ?? 200 * 1024 * 1024);
/** Files that can be the active log, and the auxiliary ones to ignore. */
export const LOG_INCLUDE = new RegExp(env.VSM_LOG_INCLUDE ?? "\\.log$", "i");
export const LOG_EXCLUDE = new RegExp(env.VSM_LOG_EXCLUDE ?? "\\.(configSync|secondary)\\.log$", "i");

function tailerOptions(source: FileSource): TailerOptions {
  const remote = source instanceof SmbFileSource;
  const pollMs = +(env.VSM_POLL_MS ?? 1000);
  return {
    source,
    include: LOG_INCLUDE,
    exclude: LOG_EXCLUDE,
    pollMs,
    listMs: remote ? +(env.VSM_LIST_MS ?? 5000) : pollMs,
    backfillBytes: +(env.VSM_BACKFILL_BYTES ?? 512 * 1024),
    maxReadBytes: +(env.VSM_MAX_READ_BYTES ?? (remote ? 1024 * 1024 : 4 * 1024 * 1024)),
    maxBacklogBytes: remote ? 16 * 1024 * 1024 : Infinity,
  };
}

class Hub {
  readonly tailer: LogTailer;
  readonly history: History;
  private fileStart: number | null = null;
  private parser = new EntryParser();
  private grouper = new Grouper();
  private summaries = new Map<string, EventSummary>();
  private listeners = new Set<Listener>();
  private entriesTotal = 0;
  private lastEntryAt = Date.now();
  private flushTimer: NodeJS.Timeout;
  private statusTimer: NodeJS.Timeout;

  constructor(
    readonly id: SourceId,
    readonly label: string,
    source: FileSource,
    private sources: () => SourceInfo[],
  ) {
    this.grouper.idPrefix = `${id}-`;
    this.tailer = new LogTailer(tailerOptions(source));
    this.history = new History({
      source,
      idPrefix: `${id}-`,
      accept: (name) => LOG_INCLUDE.test(name) && !LOG_EXCLUDE.test(name),
      activeFile: () => this.tailer.file,
      maxBytes: HISTORY_MAX_BYTES,
      pauseMs: source instanceof SmbFileSource ? 50 : 0,
    });
    this.tailer.on("lines", (lines: string[]) => this.ingest(lines));
    this.tailer.on("file", (name: string, reason: string) => this.onFile(name, reason));
    this.flushTimer = setInterval(() => this.flush(), FLUSH_MS);
    this.statusTimer = setInterval(() => this.broadcast({ type: "status", status: this.status(), sources: this.sources() }), 1000);
    this.tailer.start();
  }

  subscribe(fn: Listener) {
    this.listeners.add(fn);
    fn({ type: "snapshot", source: this.id, events: this.snapshot(), status: this.status(), sources: this.sources() });
    return () => this.listeners.delete(fn);
  }

  snapshot(limit = SNAPSHOT_SIZE) {
    const all = [...this.summaries.values()];
    return all.slice(Math.max(0, all.length - limit));
  }

  detail(id: string) {
    const g = this.grouper.get(id) ?? this.history.detail(id);
    if (!g) return null;
    return { summary: summarize(g), lines: rawLines(g).map((l) => l.text), truncated: g.count > g.entries.length };
  }

  /** Text report of everything in the Unclassified buckets, live or of an opened old log. */
  unclassified(file: string | null) {
    if (file) return this.history.unclassified(file, this.label);
    return unclassifiedReport(this.grouper.ofKind("other"), this.label);
  }

  status(): TailerStatus {
    const t = this.tailer;
    return {
      dir: t.opts.source.label,
      file: t.file,
      offset: t.offset,
      size: t.size,
      lastPollAt: t.lastPollAt,
      lastDataAt: t.lastDataAt,
      error: t.error,
      bytesTotal: t.bytesTotal,
      entriesTotal: this.entriesTotal,
      pollMs: t.opts.pollMs,
      fileStart: this.fileStart,
    };
  }

  info(): SourceInfo {
    const t = this.tailer;
    const state = t.halted ? "stopped" : t.error ? "error" : t.lastPollAt ? "ok" : "connecting";
    return { id: this.id, label: this.label, state, error: t.error, file: t.file };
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
    this.fileStart = null;
    this.findStart(name).catch(() => {});
  }

  /** Reading may have begun near the end of the file, so look up when it starts for the timeline. */
  private async findStart(name: string) {
    const chunk = await this.tailer.opts.source.read(name, 0, 64 * 1024);
    if (!chunk || this.tailer.file !== name) return;
    const parser = new EntryParser(name);
    const first = [...parser.push(chunk.data.toString("utf8").split("\n")), ...parser.flush()][0];
    this.fileStart = first?.ts ?? null;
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
    this.history.dispose();
    this.tailer.stop();
    clearInterval(this.flushTimer);
    clearInterval(this.statusTimer);
  }
}

/** All the sources being followed, each with its own hub, so their events never mix. */
class Hubs {
  private hubs = new Map<SourceId, Hub>();
  private running = new Map<SourceId, string>();
  private streams = new Set<() => void>();

  constructor() {
    if (env.DEMO === "1") {
      this.add("demo", "Demo", new LocalFileSource(path.resolve(/* turbopackIgnore: true */ env.VSM_LOG_DIR ?? "./demo-logs")));
    } else if (env.VSM_LOG_DIR) {
      this.add("local", "Local folder", new LocalFileSource(path.resolve(/* turbopackIgnore: true */ env.VSM_LOG_DIR)));
    } else if (env.NODE_ENV !== "production" && existsSync("./demo-logs")) {
      this.add("demo", "Demo", new LocalFileSource(path.resolve("./demo-logs")));
    }
    this.apply(loadConfig());
  }

  /** Start, restart or stop servers to match the config. Unchanged ones keep running. */
  apply(config: Config) {
    let changed = false;
    for (const id of SERVER_IDS) {
      const c = config[id];
      const key = c ? JSON.stringify([c.address, c.folder, c.username, c.password]) : undefined;
      // Saving again also retries a server that gave up on a refused login.
      if (key === this.running.get(id) && !this.hubs.get(id)?.tailer.halted) continue;
      changed = true;
      this.hubs.get(id)?.dispose();
      this.hubs.delete(id);
      this.running.delete(id);
      if (c && key) {
        this.add(id, id === "primary" ? "Primary" : "Secondary", new SmbFileSource(c));
        this.running.set(id, key);
      }
    }
    // Browsers reconnect on their own and pick up the new set.
    if (changed) for (const close of [...this.streams]) close();
  }

  subscribe(wanted: string | null, fn: Listener, close: () => void) {
    this.streams.add(close);
    const hub = this.hubs.get(wanted as SourceId) ?? this.fallback();
    const off = hub?.subscribe(fn);
    if (!hub) fn({ type: "snapshot", source: null, events: [], status: null, sources: [] });
    return () => {
      this.streams.delete(close);
      off?.();
    };
  }

  /** Event ids start with their source: "primary-…". */
  detail(eventId: string) {
    return this.hubs.get(eventId.split("-")[0] as SourceId)?.detail(eventId) ?? null;
  }

  history(source: string | null) {
    return this.hubs.get(source as SourceId)?.history ?? null;
  }

  unclassified(source: string | null, file: string | null) {
    return this.hubs.get(source as SourceId)?.unclassified(file) ?? null;
  }

  sources = (): SourceInfo[] =>
    (["primary", "secondary", "local", "demo"] as const).flatMap((id) => this.hubs.get(id)?.info() ?? []);

  private fallback() {
    const first = this.sources()[0];
    return first && this.hubs.get(first.id);
  }

  private add(id: SourceId, label: string, source: FileSource) {
    this.hubs.set(id, new Hub(id, label, source, this.sources));
  }
}

// One set per server process (survives dev hot reloads).
const g = globalThis as unknown as { __vsmHubs?: Hubs };

export function getHubs(): Hubs {
  return (g.__vsmHubs ??= new Hubs());
}
