import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import type { ServerConfig } from "./config";

export interface LogFile {
  name: string;
  size: number;
  /** Sort key for "which log is active": highest wins. */
  rank: number;
  /** Last modified. */
  written: number;
}

export interface Chunk {
  /** Current file size. */
  size: number;
  /** Changes when the name is reused by a new file. */
  id: string;
  data: Buffer;
}

/**
 * One folder of log files. Every read is open -> read -> close, so no handle is left on the VSM
 * server's file, which could block VSM from renaming or zipping it at rotation.
 */
export interface FileSource {
  /** Shown in the UI. */
  readonly label: string;
  list(): Promise<LogFile[]>;
  /** Also other file types, and folders one level down, where old logs may be moved. "/"-separated names. */
  listAll(): Promise<LogFile[]>;
  /** Up to `length` bytes from `offset`; null if the file is gone. Length 0 only checks the size. */
  read(name: string, offset: number, length: number): Promise<Chunk | null>;
  dispose(): void;
}

export class SourceError extends Error {
  constructor(
    message: string,
    readonly kind: string,
  ) {
    super(message);
  }
  /** Retrying a refused login could lock the account, so wait for new settings instead. */
  get fatal() {
    return this.kind === "auth";
  }
}

const MAX_SUBFOLDERS = 20;

export class LocalFileSource implements FileSource {
  constructor(readonly label: string) {}

  async list() {
    return (await this.scan("")).files;
  }

  async listAll() {
    const { files, folders } = await this.scan("");
    for (const f of folders.slice(0, MAX_SUBFOLDERS)) files.push(...(await this.scan(`${f}/`)).files);
    return files;
  }

  private async scan(prefix: string) {
    const names = await fs.readdir(path.join(/* turbopackIgnore: true */ this.label, prefix)).catch(() => [] as string[]);
    const files: LogFile[] = [];
    const folders: string[] = [];
    for (const name of names) {
      const st = await fs.stat(path.join(/* turbopackIgnore: true */ this.label, prefix, name)).catch(() => null);
      if (st?.isFile()) files.push({ name: prefix + name, size: st.size, rank: st.mtimeMs, written: st.mtimeMs });
      else if (st?.isDirectory()) folders.push(name);
    }
    return { files, folders };
  }

  async read(name: string, offset: number, length: number) {
    const fh = await fs.open(path.join(/* turbopackIgnore: true */ this.label, name), "r").catch(() => null);
    if (!fh) return null;
    try {
      const st = await fh.stat();
      const buf = Buffer.allocUnsafe(Math.max(0, Math.min(length, st.size - offset)));
      const { bytesRead } = buf.length ? await fh.read(buf, 0, buf.length, offset) : { bytesRead: 0 };
      return { size: st.size, id: `${st.ino}:${st.birthtimeMs}`, data: buf.subarray(0, bytesRead) };
    } finally {
      await fh.close();
    }
  }

  dispose() {}
}

const REQUEST_TIMEOUT_MS = 20_000;

interface Reply {
  id: number;
  error?: string;
  kind?: string;
  missing?: boolean;
  files?: { name: string; size: number; created: number; written: number }[];
  size?: number;
  created?: number;
  data?: string;
}

/** A folder on a Windows server, read through smb/reader.py (one helper process per server). */
export class SmbFileSource implements FileSource {
  readonly label: string;
  private proc: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private pending = new Map<number, { resolve: (r: Reply) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private disposed = false;

  constructor(private cfg: ServerConfig) {
    this.label = `\\\\${cfg.address}\\${cfg.folder}`;
  }

  list() {
    return this.listing("list");
  }

  listAll() {
    return this.listing("listAll");
  }

  private async listing(op: string) {
    const r = await this.request({ op });
    return (r.files ?? []).map((f) => ({
      name: f.name,
      size: f.size,
      // Windows doesn't update "modified" in listings while a file is still being written, so the
      // newest *created* log is the active one. A copied-in old log has modified < created.
      rank: Math.min(f.created, f.written),
      written: f.written,
    }));
  }

  async read(name: string, offset: number, length: number) {
    const r = await this.request({ op: "read", name, offset, length });
    if (r.missing) return null;
    return { size: r.size ?? 0, id: String(r.created), data: Buffer.from(r.data ?? "", "base64") };
  }

  dispose() {
    this.disposed = true;
    this.kill(new SourceError("closed", "closed"));
  }

  private request(body: Record<string, unknown>): Promise<Reply> {
    if (this.disposed) return Promise.reject(new SourceError("closed", "closed"));
    const proc = this.proc ?? this.launch();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => this.kill(new SourceError("The server stopped responding", "unreachable")),
        REQUEST_TIMEOUT_MS,
      );
      this.pending.set(id, { resolve, reject, timer });
      proc.stdin.write(JSON.stringify({ ...body, id }) + "\n");
    });
  }

  private launch() {
    const root = process.cwd();
    const venv = path.join(/* turbopackIgnore: true */ root, ".venv/bin/python");
    const python = process.env.SMB_PYTHON ?? (existsSync(/* turbopackIgnore: true */ venv) ? venv : "python3");
    const proc = spawn(python, [path.join(/* turbopackIgnore: true */ root, "smb/reader.py")]);
    this.proc = proc;
    let stderr = "";
    proc.stderr.on("data", (d) => (stderr = (stderr + d).slice(-2000)));
    proc.stdin.on("error", () => {}); // reported through "close"
    const gone = (why: string) => {
      if (this.proc === proc) this.kill(new SourceError(why, "helper"));
    };
    proc.on("error", (e) => gone(`Can't start the SMB reader: ${e.message}`));
    proc.on("close", () => {
      if (stderr.includes("No module named")) gone("The SMB reader isn't installed (see README: Development)");
      else gone(`The SMB reader stopped: ${stderr.trim().split("\n").pop() || "no error given"}`);
    });
    createInterface({ input: proc.stdout }).on("line", (line) => {
      const r = JSON.parse(line) as Reply;
      const p = this.pending.get(r.id);
      if (!p) return;
      this.pending.delete(r.id);
      clearTimeout(p.timer);
      if (r.error) p.reject(new SourceError(r.error, r.kind ?? "other"));
      else p.resolve(r);
    });
    const { host, port } = splitAddress(this.cfg.address);
    const { folder, username, password } = this.cfg;
    proc.stdin.write(JSON.stringify({ host, port, folder, username, password }) + "\n");
    return proc;
  }

  private kill(err: Error) {
    const proc = this.proc;
    this.proc = null;
    proc?.kill();
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }
}

function splitAddress(address: string) {
  const [host, port] = address.split(":");
  return { host, port: port ? +port : 445 };
}
