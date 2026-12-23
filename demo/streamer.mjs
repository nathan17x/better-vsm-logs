#!/usr/bin/env node
// Demo log replayer: re-writes a captured VSM log into ./demo-logs, paced by the log's own
// timestamps, so the web app can tail it as if VSM were writing it live.
//
//   node demo/streamer.mjs [--source file.log] [--out ./demo-logs] [--port 4100]
//                          [--speed 1] [--start 13:40] [--paused]
//
// Seeking behaves like a VSM log rotation: the current file is closed, moved into
// <out>/archive and gzipped, and a new "<stem> HH-MM.log" starts at the new time.
// Controls: http://localhost:4100 (or the app's demo bar), or keys in this terminal:
//   space play/pause · ←/→ ±1 min · ↑/↓ ±10 min · +/- speed · q quit
//
// Zero dependencies on purpose.

import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import zlib from "node:zlib";
import { pipeline } from "node:stream/promises";

// --- args ----------------------------------------------------------------------
const args = parseArgs(process.argv.slice(2));
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const source = path.resolve(args.source ?? findDefaultSource(root));
const outDir = path.resolve(args.out ?? path.join(root, "demo-logs"));
const archiveDir = path.join(outDir, "archive");
const port = +(args.port ?? 4100);
const SPEEDS = [0.5, 1, 2, 5, 10, 30, 60];
const TICK_MS = 100;
const MAX_ARCHIVES = 8;

// --- index the source file -------------------------------------------------------
console.log(`indexing ${path.basename(source)} …`);
const buf = fs.readFileSync(source);
const { starts, times, runMax, preambleEnd, day } = indexLog(buf);
const N = starts.length;
const first = times[0];
const last = runMax[N - 1];
const histogram = buildHistogram();
const stemMatch = /^(.*?)(\d\d-\d\d)\.log$/i.exec(path.basename(source));
const stem = stemMatch ? stemMatch[1] : path.basename(source, ".log") + " ";
console.log(`${N.toLocaleString()} entries, ${fmt(first)} → ${fmt(last)} (${day})`);

// --- playback state --------------------------------------------------------------
const state = {
  playing: !args.paused,
  speed: SPEEDS.includes(+args.speed) ? +args.speed : 1,
  clock: args.start ? parseTime(args.start) : first,
  idx: 0,
  file: null,
  fd: null,
  bytes: 0,
  ended: false,
};

let lastTick = Date.now();
let auxTimer = 0;

fs.mkdirSync(archiveDir, { recursive: true });
// File work starts only once the control port is ours (see listen below), so a second copy
// can't rotate the files out from under one that's already running.

function tick() {
  const now = Date.now();
  const dt = now - lastTick;
  lastTick = now;
  if (!state.playing || state.ended) return;
  state.clock += dt * state.speed;
  let end = state.idx;
  while (end < N && runMax[end] <= state.clock) end++;
  if (end > state.idx) {
    const from = starts[state.idx];
    const to = end < N ? starts[end] : buf.length;
    fs.writeSync(state.fd, buf, from, to - from);
    state.bytes += to - from;
    state.idx = end;
  }
  if (state.idx >= N) {
    state.ended = true;
    state.playing = false;
    console.log("\nend of source log — paused");
  }
  // Auxiliary files the tailer must ignore.
  auxTimer += dt;
  if (auxTimer > 5000) {
    auxTimer = 0;
    const t = fmt(state.clock);
    const base = state.file.replace(/\.log$/, "");
    fs.appendFileSync(`${base}.configSync.log`, `@${t} configSync heartbeat (demo)\r\n`);
    fs.appendFileSync(`${base}.secondary.log`, `@${t} secondary heartbeat (demo)\r\n`);
  }
  status();
}

// --- seeking = rotation ------------------------------------------------------------
function seek(ms, reason) {
  ms = Math.max(first, Math.min(last, ms));
  rotate();
  state.clock = ms;
  state.idx = lowerBound(runMax, ms);
  state.ended = state.idx >= N;
  state.file = path.join(outDir, `${stem}${minuteTag(ms)}.log`);
  state.fd = fs.openSync(state.file, "a");
  state.bytes = 0;
  // VSM starts each file with a banner + system information block.
  const banner = `=== ${day} ${fmt(ms)} ========== Logging Started [demo replay${reason ? `: ${reason}` : ""}] on demo\r\n`;
  fs.writeSync(state.fd, banner);
  const pre = buf.subarray(0, preambleEnd).toString("utf8").replace(/^=== .*\r?\n/gm, "");
  fs.writeSync(state.fd, pre);
  lastTick = Date.now();
  console.log(`\n→ ${path.basename(state.file)} from ${fmt(ms)}`);
}

function rotate() {
  if (state.fd != null) {
    fs.closeSync(state.fd);
    state.fd = null;
  }
  if (state.file && fs.existsSync(state.file)) archive(state.file);
  for (const aux of fs.readdirSync(outDir).filter((f) => /\.(configSync|secondary)\.log$/i.test(f))) {
    archive(path.join(outDir, aux));
  }
}

function archive(file) {
  let dest = path.join(archiveDir, path.basename(file));
  if (fs.existsSync(dest) || fs.existsSync(dest + ".gz")) dest = dest.replace(/\.log$/, ` (${Date.now()}).log`);
  fs.renameSync(file, dest);
  // Compress in the background, like VSM zipping old logs.
  pipeline(fs.createReadStream(dest), zlib.createGzip(), fs.createWriteStream(dest + ".gz"))
    .then(() => fs.promises.unlink(dest))
    .then(pruneArchive)
    .catch((err) => console.error("archive failed:", err.message));
}

function pruneArchive() {
  const files = fs
    .readdirSync(archiveDir)
    .filter((f) => f.endsWith(".gz"))
    .map((f) => ({ f, t: fs.statSync(path.join(archiveDir, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  for (const { f } of files.slice(MAX_ARCHIVES * 3)) fs.rmSync(path.join(archiveDir, f), { force: true });
}

function archiveLeftovers() {
  for (const f of fs.readdirSync(outDir)) {
    if (f.endsWith(".log")) archive(path.join(outDir, f));
  }
}

// --- control ------------------------------------------------------------------------
function control(action, value) {
  switch (action) {
    case "play":
      if (state.ended) seek(first, "restart");
      state.playing = true;
      break;
    case "pause":
      state.playing = false;
      break;
    case "toggle":
      return control(state.playing ? "pause" : "play");
    case "seek": {
      const ms = typeof value === "number" ? value : parseTime(String(value));
      if (Number.isFinite(ms)) seek(ms, `seek ${fmt(ms)}`);
      break;
    }
    case "skip":
      seek(state.clock + +value * 1000, `skip ${value > 0 ? "+" : ""}${value}s`);
      break;
    case "speed":
      if (SPEEDS.includes(+value)) state.speed = +value;
      break;
    case "faster":
      state.speed = SPEEDS[Math.min(SPEEDS.length - 1, SPEEDS.indexOf(state.speed) + 1)];
      break;
    case "slower":
      state.speed = SPEEDS[Math.max(0, SPEEDS.indexOf(state.speed) - 1)];
      break;
    default:
      throw new Error(`unknown action ${action}`);
  }
  return snapshot();
}

function snapshot() {
  return {
    playing: state.playing,
    ended: state.ended,
    speed: state.speed,
    speeds: SPEEDS,
    clock: Math.round(state.clock),
    clockText: fmt(state.clock),
    first,
    last,
    day,
    file: state.file ? path.basename(state.file) : null,
    outDir,
    source: path.basename(source),
    progress: state.idx / N,
  };
}

// --- HTTP API -----------------------------------------------------------------------
http
  .createServer(async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "content-type");
    if (req.method === "OPTIONS") return res.end();
    const url = new URL(req.url, "http://x");
    try {
      if (url.pathname === "/api/state") return json(res, snapshot());
      if (url.pathname === "/api/histogram") return json(res, { first, bucketMs: 60_000, counts: histogram });
      if (url.pathname === "/api/control" && req.method === "POST") {
        const body = JSON.parse((await readBody(req)) || "{}");
        return json(res, control(body.action, body.value));
      }
      if (url.pathname === "/") {
        res.setHeader("content-type", "text/html; charset=utf-8");
        return res.end(PAGE);
      }
      res.statusCode = 404;
      res.end("not found");
    } catch (err) {
      res.statusCode = 400;
      json(res, { error: err.message });
    }
  })
  .on("error", (err) => {
    if (err.code === "EADDRINUSE") {
      console.error(`\nport ${port} is already in use: another demo streamer is probably running.`);
      console.error(`stop it first, or use --port and --out to run a separate one.`);
      process.exit(1);
    }
    throw err;
  })
  .listen(port, () => {
    archiveLeftovers();
    seek(state.clock, "start");
    setInterval(tick, TICK_MS);
    console.log(`demo controls on http://localhost:${port}  ·  writing to ${outDir}`);
  });

function json(res, obj) {
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve) => {
    let s = "";
    req.on("data", (c) => (s += c));
    req.on("end", () => resolve(s));
  });
}

// --- keyboard -------------------------------------------------------------------------
if (process.stdin.isTTY) {
  process.stdin.setRawMode(true);
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (k) => {
    const map = {
      " ": ["toggle"],
      "\u001b[C": ["skip", 60],
      "\u001b[D": ["skip", -60],
      "\u001b[A": ["skip", 600],
      "\u001b[B": ["skip", -600],
      "+": ["faster"],
      "=": ["faster"],
      "-": ["slower"],
    };
    if (k === "q" || k === "\u0003") process.exit(0);
    if (map[k]) control(...map[k]);
    status(true);
  });
}

let lastStatus = 0;
function status(force) {
  if (!process.stdout.isTTY) return;
  const now = Date.now();
  if (!force && now - lastStatus < 500) return;
  lastStatus = now;
  const line = `${state.playing ? "▶" : "⏸"} ${fmt(state.clock)}  ×${state.speed}  ${(state.idx / N * 100).toFixed(1)}%  ${(state.bytes / 1024).toFixed(0)} KB  [space ←/→ ↑/↓ +/- q]`;
  process.stdout.write(`\r\x1b[2K${line}`);
}

// --- helpers ----------------------------------------------------------------------------
function indexLog(b) {
  const starts = [];
  const times = [];
  let day = "1970-01-01";
  let preambleEnd = 0;
  let pos = 0;
  while (pos < b.length) {
    const c = b[pos];
    if (c === 0x40 /* @ */ && b[pos + 3] === 0x3a && b[pos + 6] === 0x3a && b[pos + 9] === 0x2e) {
      // @HH:MM:SS.mmm
      const t = b.toString("latin1", pos + 1, pos + 13);
      // The System Information block right after the banner belongs to the preamble.
      const rest = b.toString("latin1", pos + 14, pos + 34);
      if (starts.length === 0 && rest.startsWith("System Information")) {
        // skip — part of preamble
      } else {
        if (starts.length === 0) preambleEnd = pos;
        starts.push(pos);
        times.push(parseTime(t));
      }
    } else if (c === 0x3d && b[pos + 1] === 0x3d && b[pos + 2] === 0x3d) {
      // === YYYY-MM-DD HH:MM:SS.mmm
      const s = b.toString("latin1", pos + 4, pos + 27);
      if (/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}$/.test(s)) {
        day = s.slice(0, 10);
        if (starts.length > 0) {
          starts.push(pos);
          times.push(parseTime(s.slice(11)));
        }
      }
    }
    const nl = b.indexOf(0x0a, pos);
    if (nl < 0) break;
    pos = nl + 1;
  }
  // Timestamps aren't strictly ordered (entries are written as they complete), so pace by the
  // running maximum.
  const runMax = new Float64Array(times.length);
  let m = -Infinity;
  for (let i = 0; i < times.length; i++) runMax[i] = m = Math.max(m, times[i]);
  return { starts, times, runMax, preambleEnd, day };
}

function buildHistogram() {
  const buckets = new Array(Math.ceil((last - first) / 60_000) + 1).fill(0);
  for (let i = 0; i < N; i++) buckets[Math.floor((times[i] - first) / 60_000)]++;
  return buckets;
}

function lowerBound(arr, v) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function parseTime(s) {
  const m = /^(\d{1,2}):(\d\d)(?::(\d\d)(?:\.(\d{1,3}))?)?$/.exec(s.trim());
  if (!m) return NaN;
  return ((+m[1] * 60 + +m[2]) * 60 + +(m[3] ?? 0)) * 1000 + +(m[4] ?? 0);
}

function fmt(ms) {
  ms = Math.max(0, Math.round(ms));
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)}.${p(ms % 1000, 3)}`;
}

function minuteTag(ms) {
  return fmt(ms).slice(0, 5).replace(":", "-");
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next == null || next.startsWith("--")) out[key] = true;
    else out[key] = argv[++i];
  }
  return out;
}

function findDefaultSource(dir) {
  const logs = fs.readdirSync(dir).filter((f) => f.endsWith(".log") && !/\.(configSync|secondary)\.log$/i.test(f));
  if (!logs.length) {
    console.error("no source log found — pass --source <file>");
    process.exit(1);
  }
  return path.join(dir, logs[0]);
}

const PAGE = `<!doctype html><meta charset=utf-8><title>VSM demo streamer</title>
<style>body{font:14px system-ui;background:#0a0a0a;color:#e5e5e5;margin:2rem}button{background:#262626;color:inherit;border:1px solid #404040;border-radius:6px;padding:.4rem .7rem;margin:.15rem;cursor:pointer}input{background:#171717;color:inherit;border:1px solid #404040;border-radius:6px;padding:.35rem}#t{font:600 28px ui-monospace,monospace}</style>
<h3>VSM demo streamer</h3><div id=t>--</div><p id=f></p>
<button onclick="c('toggle')">play / pause</button>
<button onclick="c('skip',-600)">−10m</button><button onclick="c('skip',-60)">−1m</button>
<button onclick="c('skip',60)">+1m</button><button onclick="c('skip',600)">+10m</button>
<button onclick="c('slower')">slower</button><button onclick="c('faster')">faster</button>
<p><input id=g placeholder="HH:MM"><button onclick="c('seek',g.value)">go</button></p>
<script>
async function c(action,value){await fetch('/api/control',{method:'POST',body:JSON.stringify({action,value})});r()}
async function r(){const s=await (await fetch('/api/state')).json();t.textContent=(s.playing?'▶ ':'⏸ ')+s.clockText+'  ×'+s.speed;f.textContent=s.file}
setInterval(r,500);r()
</script>`;
