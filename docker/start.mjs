// Container entrypoint: runs the web app and, when DEMO=1, the demo log replayer beside it.
// If either process dies the container exits, so Docker's restart policy brings both back.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const env = { ...process.env };
const children = [];
let stopping = false;

function run(name, args) {
  const child = spawn(process.execPath, args, { stdio: ["ignore", "inherit", "inherit"], env });
  children.push(child);
  child.on("exit", (code, signal) => {
    if (stopping) return;
    console.error(`${name} exited (${signal ?? code}), stopping the container`);
    shutdown(1);
  });
}

function shutdown(code) {
  if (stopping) return;
  stopping = true;
  let left = children.filter((c) => c.exitCode === null && c.signalCode === null);
  if (!left.length) process.exit(code);
  for (const c of left) {
    c.on("exit", () => {
      left = left.filter((x) => x !== c);
      if (!left.length) process.exit(code);
    });
    c.kill("SIGTERM");
  }
  // Open browser streams can keep the web server alive; don't wait for them.
  setTimeout(() => {
    for (const c of left) c.kill("SIGKILL");
    process.exit(code);
  }, 3000).unref();
}

process.on("SIGTERM", () => shutdown(0));
process.on("SIGINT", () => shutdown(0));

if (env.DEMO === "1") {
  const dir = "/demo-source";
  const log = fs.existsSync(dir) && fs.readdirSync(dir).find((f) => f.endsWith(".log") && fs.statSync(path.join(dir, f)).isFile());
  if (!log) {
    console.error(`DEMO=1 but there is no .log file in ${dir}: check the sample log mount in compose.demo.yaml`);
    process.exit(1);
  }
  // The demo always replays into its own folder, never into a mounted log share.
  env.VSM_LOG_DIR = "/tmp/demo-logs";
  fs.mkdirSync(env.VSM_LOG_DIR, { recursive: true });
  run("demo streamer", [
    "demo/streamer.mjs",
    "--source", path.join(dir, log),
    "--out", env.VSM_LOG_DIR,
    ...(env.DEMO_START ? ["--start", env.DEMO_START] : []),
    "--speed", env.DEMO_SPEED || "1",
  ]);
}

run("web app", ["server.js"]);
