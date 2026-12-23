// Print the raw lines of the first non-ambient event at/after a time, plus where unmatched entries went.
// Usage: pnpm tsx scripts/inspect.ts "<file>" HH:MM:SS [category]
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { EntryParser, finalizeEntry } from "../src/lib/vsm/parser";
import { Grouper, type Group } from "../src/lib/vsm/grouper";
import { summarize, rawLines } from "../src/lib/vsm/summarize";

const [file, at, cat] = process.argv.slice(2);
const [h, m, s] = at.split(":").map(Number);
const parser = new EntryParser(basename(file));
const grouper = new Grouper();
const lines = readFileSync(file, "utf8").split("\n");
const syncKinds = new Map<string, number>();
const groups: Group[] = [];
for (let i = 0; i < lines.length; i += 5000) {
  for (const e of parser.push(lines.slice(i, i + 5000))) grouper.add(finalizeEntry(e));
  grouper.sweep();
  for (const g of grouper.drainDirty()) if (!g.open) groups.push(g);
}
grouper.closeAll();
groups.push(...grouper.drainDirty());
for (const g of groups) if (["peerSync", "network", "vlayer", "ember", "other"].includes(g.kind)) for (const e of g.entries) syncKinds.set(e.kind, (syncKinds.get(e.kind) ?? 0) + 1);
console.log("entries landing in background buckets by kind:", Object.fromEntries(syncKinds));
const target = (h * 3600 + m * 60 + (s || 0)) * 1000;
const hit = groups
  .filter((g) => !g.ambient && (g.start % 86400000) >= target && (!cat || summarize(g).category === cat))
  .sort((a, b) => a.start - b.start)[0];
if (hit) {
  const sum = summarize(hit);
  console.log(JSON.stringify({ ...sum, details: sum.details.slice(0, 15) }, null, 1));
  for (const l of rawLines(hit).slice(0, +(process.env.N ?? 80))) console.log(l.text.slice(0, 200));
}
