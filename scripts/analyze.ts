// Offline check: run a whole log file through parser + grouper and print a sample of summaries.
// Usage: pnpm tsx scripts/analyze.ts "<file>" [HH:MM] [count]
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { EntryParser, finalizeEntry } from "../src/lib/vsm/parser";
import { Grouper } from "../src/lib/vsm/grouper";
import { summarize } from "../src/lib/vsm/summarize";
import type { EventSummary } from "../src/lib/vsm/types";

const file = process.argv[2];
const from = process.argv[3];
const count = +(process.argv[4] ?? 40);
const text = readFileSync(file, "utf8");
const parser = new EntryParser(basename(file));
const grouper = new Grouper();
const all = new Map<string, EventSummary>();
const t0 = performance.now();
let entries = 0;
const lines = text.split("\n");
for (let i = 0; i < lines.length; i += 5000) {
  for (const e of parser.push(lines.slice(i, i + 5000))) {
    grouper.add(finalizeEntry(e));
    entries++;
  }
  grouper.sweep();
  for (const g of grouper.drainDirty()) all.set(g.id, summarize(g));
}
for (const e of parser.flush()) grouper.add(finalizeEntry(e));
grouper.closeAll();
for (const g of grouper.drainDirty()) all.set(g.id, summarize(g));
const ms = performance.now() - t0;

const byCat = new Map<string, number>();
for (const s of all.values()) byCat.set(s.category, (byCat.get(s.category) ?? 0) + 1);
console.log(`${entries} entries -> ${all.size} events in ${ms.toFixed(0)}ms`);
console.log([...byCat].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}:${v}`).join("  "));
console.log("untangled:", [...all.values()].filter((s) => s.untangled).length);

const hhmm = (t: number) => new Date(t).toISOString().slice(11, 23);
let list = [...all.values()].filter((s) => !s.ambient);
if (from) {
  const [h, m] = from.split(":").map(Number);
  list = list.filter((s) => { const d = new Date(s.start); return d.getUTCHours() * 60 + d.getUTCMinutes() >= h * 60 + m; });
}
for (const s of list.slice(0, count)) {
  console.log(`${hhmm(s.start)} [${s.category}] ${s.title}  (${s.entryCount}e/${s.lineCount}l${s.untangled ? " untangled" : ""}${s.hasError ? " ERR" : ""})`);
  if (s.subtitle) console.log(`      ${s.subtitle}`);
}
