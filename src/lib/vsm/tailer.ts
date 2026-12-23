import { EventEmitter } from "node:events";
import { SourceError, type FileSource } from "./source";

export interface TailerOptions {
  source: FileSource;
  /** Files that can be the active log. */
  include: RegExp;
  /** Auxiliary logs to ignore (configSync / secondary). */
  exclude: RegExp;
  pollMs: number;
  /** How often to look for a newer file. Polls in between only read the active one. */
  listMs: number;
  /** On first start, begin this many bytes before the end of the active file. */
  backfillBytes: number;
  /** Largest single read; bigger backlogs are read in several polls. */
  maxReadBytes: number;
  /** Further behind than this (after an outage), skip to the last `backfillBytes` rather than pull it all. */
  maxBacklogBytes: number;
}

/**
 * Polls a directory for the active VSM log and emits complete lines as it grows.
 *   'lines' (lines: string[])   – complete lines, CR intact
 *   'file'  (name, reason)      – started reading a (new) file
 *   'poll'  ()                  – after each poll
 */
export class LogTailer extends EventEmitter {
  readonly opts: TailerOptions;
  file: string | null = null;
  fileId: string | null = null;
  offset = 0;
  size = 0;
  lastPollAt: number | null = null;
  lastDataAt: number | null = null;
  error: string | null = null;
  bytesTotal = 0;
  private timer: NodeJS.Timeout | null = null;
  private stopped = true;
  private firstFile = true;
  private lastListAt = 0;
  private failures = 0;
  /** Set when polling has given up until the settings change. */
  halted = false;

  constructor(opts: TailerOptions) {
    super();
    this.opts = opts;
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.schedule(0);
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.opts.source.dispose();
  }

  private schedule(ms: number) {
    if (this.stopped) return;
    this.timer = setTimeout(() => this.poll().catch((e) => this.fail(e)), ms);
  }

  private fail(e: unknown) {
    if (this.stopped) return;
    this.error = e instanceof Error ? e.message : String(e);
    this.emit("poll");
    if (e instanceof SourceError && e.fatal) {
      this.halted = true;
      return;
    }
    // Back off so a struggling server isn't hammered with reconnects.
    this.schedule(Math.min(30_000, this.opts.pollMs * 2 ** ++this.failures));
  }

  private async poll() {
    const { include, exclude, source, pollMs, listMs, maxReadBytes, maxBacklogBytes, backfillBytes } = this.opts;
    const now = Date.now();

    // 1. Which file is active?
    if (!this.file || now - this.lastListAt >= listMs) {
      const files = (await source.list()).filter((f) => include.test(f.name) && !exclude.test(f.name));
      this.lastListAt = now;
      files.sort((a, b) => b.rank - a.rank || b.name.localeCompare(a.name));
      const active = files[0]?.name;
      if (active && active !== this.file) {
        // Finish whatever is left of the old file (if it hasn't been moved away yet).
        if (this.file) await this.drain().catch(() => {});
        await this.switchTo(active, "rotated");
      }
      if (!this.file) return this.done(`no matching log in ${source.label}`);
    }

    // 2. Read only the new bytes.
    const chunk = await source.read(this.file!, this.offset, maxReadBytes);
    if (!chunk) {
      this.lastListAt = 0; // rotated away: look for the new file next time
      return this.done(null);
    }
    this.size = chunk.size;

    // 3. Did the file change underneath us?
    if (this.fileId && chunk.id !== this.fileId) {
      await this.switchTo(this.file!, "replaced");
      return this.done(null, 0);
    }
    this.fileId = chunk.id;
    if (chunk.size < this.offset) {
      this.offset = 0;
      this.emit("file", this.file, "truncated");
      return this.done(null, 0);
    }
    if (chunk.size - this.offset > maxBacklogBytes) {
      this.offset = chunk.size - backfillBytes;
      this.emit("file", this.file, "skipped ahead");
      return this.done(null, 0);
    }
    const before = this.offset;
    this.consume(chunk.data, chunk.data.length === maxReadBytes);
    // Catch up on a backlog without waiting a full interval, but leave the server some air.
    const behind = this.offset > before && chunk.size - before > maxReadBytes;
    this.done(null, behind ? 50 : pollMs);
  }

  private done(error: string | null, next = this.opts.pollMs) {
    this.lastPollAt = Date.now();
    this.failures = 0;
    this.error = error;
    this.emit("poll");
    this.schedule(next);
  }

  private async drain() {
    const { source, maxReadBytes, maxBacklogBytes } = this.opts;
    for (let left = maxBacklogBytes; left > 0; left -= maxReadBytes) {
      const chunk = await source.read(this.file!, this.offset, maxReadBytes);
      if (!chunk?.data.length || chunk.id !== this.fileId) return;
      this.consume(chunk.data, true);
    }
  }

  private async switchTo(name: string, reason: string) {
    const st = await this.opts.source.read(name, 0, 0);
    if (!st) return;
    this.file = name;
    this.fileId = st.id;
    this.size = st.size;
    this.offset = 0;
    if (this.firstFile) {
      this.offset = Math.max(0, st.size - this.opts.backfillBytes);
      reason = this.offset > 0 ? "backfill" : "start";
    }
    this.firstFile = false;
    this.emit("file", name, reason);
  }

  /** Emit complete lines; keep any partial last line for next time (by not advancing past it). */
  private consume(buf: Buffer, forcePartial: boolean) {
    if (!buf.length || this.stopped) return;
    let end = buf.lastIndexOf(0x0a);
    if (end < 0) {
      if (!forcePartial) return;
      end = buf.length - 1;
    }
    const text = buf.subarray(0, end + 1).toString("utf8");
    this.offset += end + 1;
    this.bytesTotal += end + 1;
    this.lastDataAt = Date.now();
    const lines = text.split("\n");
    lines.pop(); // trailing empty after final \n
    if (lines.length) this.emit("lines", lines);
  }
}
