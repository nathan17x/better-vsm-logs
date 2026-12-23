import type { EntryKind, LogEntry } from "./types";

// @11:00:19.106 A#01360168-0000 [Et: 43.791ms, Qt:0.022ms] A#01360167-0000 {PanelContext: …}
const HEADER_RE = /^@(\d\d):(\d\d):(\d\d)\.(\d{3}) ([AB]#\d+)-\d+ (.*)$/;
const TIMING_RE = /^\[Et:[^\]]*\]\s?/;
const PARENT_RE = /^([AB]#\d+)-\d+ /;
// === 2026-11-27 03:00:00.005 ========== Logging Started …
const BANNER_RE = /^=== (\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)\.(\d{3}) =+ ?(.*)$/;
const ORIG_TIME_RE = /^(\d\d):(\d\d):(\d\d)\.(\d{3}) - (Success|Failure):/;

/**
 * Incremental parser: feed it complete lines, it emits complete entries.
 * An entry is complete once the next header line arrives (or on flush()).
 */
export class EntryParser {
  private pending: LogEntry | null = null;
  private seq = 0;
  /**
   * Midnight of the current log day. Timestamps are "naive": the VSM wall-clock time encoded
   * as if it were UTC, so every consumer can format with timeZone: "UTC" and see log time.
   */
  private dayBase: number;
  private lastTs = 0;

  constructor(fileName?: string) {
    this.dayBase = dayBaseFromName(fileName) ?? startOfToday();
  }

  /** Call when the tailer switches to a new file. */
  resetForFile(fileName: string) {
    const base = dayBaseFromName(fileName);
    if (base != null) this.dayBase = base;
    this.lastTs = 0;
  }

  /** Returns any entries completed by these lines. */
  push(lines: string[]): LogEntry[] {
    const out: LogEntry[] = [];
    for (const raw of lines) {
      const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
      if (line.startsWith("@")) {
        const m = HEADER_RE.exec(line);
        if (m) {
          if (this.pending) out.push(this.pending);
          this.pending = this.headerEntry(m, line);
          continue;
        }
      } else if (line.startsWith("===")) {
        const m = BANNER_RE.exec(line);
        if (m) {
          if (this.pending) out.push(this.pending);
          this.dayBase = Date.UTC(+m[1], +m[2] - 1, +m[3]);
          const ts = this.dayBase + msOfDay(m[4], m[5], m[6], m[7]);
          this.lastTs = ts;
          this.pending = {
            seq: ++this.seq,
            ts,
            time: `${m[4]}:${m[5]}:${m[6]}.${m[7]}`,
            tag: "",
            head: m[8].trim(),
            header: line,
            body: [],
            kind: "banner",
          };
          continue;
        }
      }
      // Continuation line (or junk before the first header).
      if (this.pending) {
        if (line.trim() === "" && this.pending.body.length === 0) continue;
        this.pending.body.push(line);
      }
    }
    return out;
  }

  /** Emit the in-progress entry (used when the file goes quiet). */
  flush(): LogEntry[] {
    if (!this.pending) return [];
    const e = this.pending;
    this.pending = null;
    trimTrailingBlank(e);
    return [e];
  }

  hasPending() {
    return this.pending != null;
  }

  private headerEntry(m: RegExpExecArray, line: string): LogEntry {
    let ts = this.dayBase + msOfDay(m[1], m[2], m[3], m[4]);
    // Crossed midnight inside one file.
    if (this.lastTs && ts < this.lastTs - 12 * 3600_000) {
      this.dayBase += 24 * 3600_000;
      ts += 24 * 3600_000;
    }
    this.lastTs = Math.max(this.lastTs, ts);

    let rest = m[6];
    rest = rest.replace(TIMING_RE, "");
    let parent: string | undefined;
    const pm = PARENT_RE.exec(rest);
    if (pm) {
      parent = pm[1];
      rest = rest.slice(pm[0].length);
    }
    const head = rest.trim();
    const entry: LogEntry = {
      seq: ++this.seq,
      ts,
      time: `${m[1]}:${m[2]}:${m[3]}.${m[4]}`,
      tag: m[5],
      parent,
      head,
      header: line,
      body: [],
      kind: "unknown",
    };
    const om = ORIG_TIME_RE.exec(head);
    if (om) {
      let o = this.dayBase + msOfDay(om[1], om[2], om[3], om[4]);
      if (o > ts + 3600_000) o -= 24 * 3600_000;
      entry.origTs = o;
    }
    return entry;
  }
}

/** Fill in `kind` — done after the body is complete because some kinds depend on body lines. */
export function classify(e: LogEntry): EntryKind {
  if (e.kind === "banner") return "banner";
  const h = e.head;
  // Crosspoint made by an external router controller over ProBel SW-P-08.
  if (/\[from [^\]]*\bpro-bel\b/.test(h)) return "probel";
  // jump to "this" page on {PanelButton: …} triggered by {GP-I/O: O:… "…"}
  if (h.startsWith("jump to ")) return "pageJump";
  if (h.includes("{ButtonCache:")) return h.endsWith("- pressed") ? "buttonPress" : "buttonRelease";
  if (h.startsWith("{PanelContext:")) return "panelContext";
  if (h.startsWith("{StoredSignal:")) return "storedSignal";
  if (h.startsWith("{StoredGPI:")) return "storedGpi";
  if (h.startsWith("{Storage Disk:")) return "storage";
  if (h.startsWith("{Node:")) return "node";
  if (h.includes("• cpc: retry")) return "cpcRetry";
  if (h.startsWith("{Signal:") || h.startsWith("{GP-I/O:")) return "signal";
  if (h.includes("Detected possible loss of GPO")) return "gpoWarn";
  if (/ - (Success|Failure):/.test(h)) return "confirm";
  if (h.startsWith("vLayer:")) return "vlayer";
  if (/source format change detected/.test(h)) return "formatSource";
  if (h.startsWith("target format change")) return "formatTarget";
  if (h.startsWith("- Networking Layer:")) return "networking";
  if (h.startsWith("- Internal Layer Sync")) return "internalSync";
  if (h.startsWith("System Time:") || h.includes("Server time offset")) return "time";
  if (/ - (Disconnect|Reconnecting)\.\.\.|\sc Error: |\(TCP\) - restarting|- Connect(ed)?\b/.test(h)) return "conn";
  // Tally / GPI input changes arrive from a connection header with a `' I:` body line.
  if (!e.parent && e.body.some((l) => l.includes("' I:"))) return "tallyIn";
  if (/^-? ?Server \S+ \(SN/.test(h) || h.startsWith("[forwarded from")) return "sync";
  if (/^- \S+ \(TCP\) \[/.test(h)) return "gadget";
  return "unknown";
}

function trimTrailingBlank(e: LogEntry) {
  while (e.body.length && e.body[e.body.length - 1].trim() === "") e.body.pop();
}

export function finalizeEntry(e: LogEntry): LogEntry {
  trimTrailingBlank(e);
  e.kind = classify(e);
  return e;
}

function msOfDay(h: string, m: string, s: string, ms: string) {
  return ((+h * 60 + +m) * 60 + +s) * 1000 + +ms;
}

function dayBaseFromName(name?: string): number | null {
  if (!name) return null;
  const m = /(\d{4})-(\d\d)-(\d\d)/.exec(name);
  if (!m) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3]);
}

function startOfToday() {
  const d = new Date();
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
}
