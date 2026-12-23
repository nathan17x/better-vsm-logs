import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import path from "node:path";

/**
 * Where the log files live. In production this is the VSM log folder reached over SMB — either a
 * read-only CIFS mount on the collector (then LocalFileSource works as-is) or an SMB client library.
 * Every read is open -> read -> close so no handle is ever held on the VSM server's file, which
 * would otherwise block VSM from renaming / zipping it at rotation.
 */
export interface FileSource {
  list(dir: string): Promise<{ name: string; size: number; mtimeMs: number }[]>;
  stat(file: string): Promise<{ size: number; id: string; mtimeMs: number } | null>;
  read(file: string, offset: number, length: number): Promise<Buffer>;
}

export class LocalFileSource implements FileSource {
  async list(dir: string) {
    const names = await fs.readdir(dir).catch(() => [] as string[]);
    const out: { name: string; size: number; mtimeMs: number }[] = [];
    for (const name of names) {
      const st = await fs.stat(path.join(dir, name)).catch(() => null);
      if (st?.isFile()) out.push({ name, size: st.size, mtimeMs: st.mtimeMs });
    }
    return out;
  }

  async stat(file: string) {
    const st = await fs.stat(file).catch(() => null);
    if (!st) return null;
    // ino + birthtime identifies "same name, new file" (rotation that reuses a name).
    return { size: st.size, id: `${st.ino}:${st.birthtimeMs}`, mtimeMs: st.mtimeMs };
  }

  async read(file: string, offset: number, length: number) {
    const fh = await fs.open(file, "r");
    try {
      const buf = Buffer.allocUnsafe(length);
      const { bytesRead } = await fh.read(buf, 0, length, offset);
      return buf.subarray(0, bytesRead);
    } finally {
      await fh.close();
    }
  }
}

export interface TailerOptions {
  dir: string;
  /** Files that can be the active log. */
  include: RegExp;
  /** Auxiliary logs to ignore (configSync / secondary). */
  exclude: RegExp;
  pollMs: number;
  /** On first start, begin this many bytes before the end of the active file. */
  backfillBytes: number;
  /** Largest single read; bigger backlogs are read in several polls. */
  maxReadBytes: number;
  source?: FileSource;
}

/**
 * Polls a directory for the active VSM log and emits complete lines as it grows.
 *   'lines' (lines: string[])   – complete lines, CR intact
 *   'file'  (name, reason)      – started reading a (new) file
 *   'poll'  ()                  – after each poll
 */
export class LogTailer extends EventEmitter {
  readonly opts: Required<TailerOptions>;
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

  constructor(opts: TailerOptions) {
    super();
    this.opts = { source: new LocalFileSource(), ...opts };
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.schedule(0);
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  private schedule(ms: number) {
    if (this.stopped) return;
    this.timer = setTimeout(() => this.poll().catch((e) => this.fail(e)), ms);
  }

  private fail(e: unknown) {
    this.error = e instanceof Error ? e.message : String(e);
    this.emit("poll");
    this.schedule(this.opts.pollMs * 2);
  }

  private async poll() {
    const { dir, include, exclude, source, pollMs, maxReadBytes } = this.opts;
    this.lastPollAt = Date.now();

    // 1. Which file is active? Newest matching file by mtime.
    const files = (await source.list(dir)).filter((f) => include.test(f.name) && !exclude.test(f.name));
    files.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
    const active = files[0]?.name ?? null;

    if (active && active !== this.file) {
      // Finish whatever is left of the old file (if it hasn't been moved away yet).
      if (this.file) await this.drain(path.join(dir, this.file)).catch(() => {});
      await this.switchTo(active, "rotated");
    }
    if (!this.file) {
      this.error = active ? null : `no matching log in ${dir}`;
      this.emit("poll");
      return this.schedule(pollMs);
    }

    // 2. Did the file change underneath us?
    const full = path.join(dir, this.file);
    const st = await source.stat(full);
    if (!st) {
      this.emit("poll");
      return this.schedule(pollMs);
    }
    if (this.fileId && st.id !== this.fileId) {
      await this.switchTo(this.file, "replaced");
      this.fileId = st.id;
    } else if (st.size < this.offset) {
      this.offset = 0;
      this.emit("file", this.file, "truncated");
    }
    this.fileId = st.id;
    this.size = st.size;

    // 3. Read only the new bytes.
    let more = false;
    if (st.size > this.offset) {
      const len = Math.min(st.size - this.offset, maxReadBytes);
      more = st.size - this.offset > maxReadBytes;
      this.consume(await source.read(full, this.offset, len), len === maxReadBytes);
    }
    this.error = null;
    this.emit("poll");
    // Catch up quickly on a backlog, otherwise wait a poll interval.
    this.schedule(more ? 10 : pollMs);
  }

  private async drain(full: string) {
    const st = await this.opts.source.stat(full);
    if (!st || st.size <= this.offset) return;
    const buf = await this.opts.source.read(full, this.offset, Math.min(st.size - this.offset, 64 * 1024 * 1024));
    this.consume(buf, true);
  }

  private async switchTo(name: string, reason: string) {
    const st = await this.opts.source.stat(path.join(this.opts.dir, name));
    this.file = name;
    this.fileId = st?.id ?? null;
    this.size = st?.size ?? 0;
    this.offset = 0;
    if (this.firstFile && st) {
      this.offset = Math.max(0, st.size - this.opts.backfillBytes);
      reason = this.offset > 0 ? "backfill" : "start";
    }
    this.firstFile = false;
    this.emit("file", name, reason);
  }

  /** Emit complete lines; keep any partial last line for next time (by not advancing past it). */
  private consume(buf: Buffer, forcePartial: boolean) {
    if (!buf.length) return;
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
