import type { Group } from "./grouper";
import type { LogEntry } from "./types";

/** Header text with names and numbers blanked, so entries of the same type share one pattern. */
export function patternOf(head: string) {
  return head
    .replace(/"[^"]*"/g, '"…"')
    .replace(/<[^<>]+>/g, "<…>")
    .replace(/\{([^{}:]+): [^{}]*\}/g, "{$1: …}")
    .replace(/\d+/g, "#");
}

/**
 * Plain-text report of every entry in these groups: complete and exactly as logged, sorted into
 * patterns with the most frequent first. Meant to be handed over for writing new rules.
 */
export function unclassifiedReport(groups: Group[], label: string, now = new Date()): string {
  const entries = groups.flatMap((g) => g.entries).sort((a, b) => a.seq - b.seq);
  const dropped = groups.reduce((n, g) => n + g.count - g.entries.length, 0);
  const files = [...new Set(groups.filter((g) => g.entries.length).map((g) => g.file))];

  const patterns = new Map<string, LogEntry[]>();
  for (const e of entries) {
    const p = patternOf(e.head);
    const list = patterns.get(p);
    if (list) list.push(e);
    else patterns.set(p, [e]);
  }

  const out = [
    "# Unclassified VSM log entries",
    "",
    "Better VSM Logs has no rule for these entries. To classify them, add a kind in",
    "src/lib/vsm/parser.ts, then place it in grouper.ts and describe it in summarize.ts.",
    "Entries are complete and exactly as logged, grouped by header pattern (# is a number, … is a name).",
    "",
    `Exported: ${now.toISOString()}`,
    `Source: ${label}`,
    `Log files: ${files.join(", ") || "none"}`,
    `Entries: ${entries.length} in ${patterns.size} patterns`,
  ];
  if (dropped) out.push(`Missing: ${dropped} more entries were too many to keep in memory`);
  if (!entries.length) out.push("", "There are no unclassified entries in memory.");
  for (const [pattern, list] of [...patterns].sort((a, b) => b[1].length - a[1].length)) {
    out.push("", `## ${list.length} × ${pattern}`, "");
    for (const e of list) out.push(e.header, ...e.body);
  }
  return out.join("\n") + "\n";
}
