import type { LogEntry } from "./types";

/**
 * Groups interleaved log entries into events.
 *
 * VSM logs carry their own causality: most entries name the entry that caused them
 * (`[Et…] A#parent-0000`), and sub-steps (`A#n-0003`) are referenced again by later
 * device-update lines. We follow those links first, which untangles concurrent events
 * deterministically. Entries without links (peer-server echoes, delayed device
 * confirmations, connection noise) are matched by the signal names they mention, by
 * time, or dropped into short-lived "ambient" buckets.
 */

export type GroupKind =
  | "panel" // button press -> panel context -> routes / storage group
  | "storage"
  | "stored"
  | "tally" // tally input change burst
  | "gpi" // one GPI input: activation, what it triggered, release
  | "node"
  | "format"
  | "signal"
  | "gpo" // ambient
  | "retry" // ambient
  | "conn" // ambient, per endpoint
  | "confirm" // ambient
  | "probel" // route made by an external ProBel controller
  | "pageJump" // panel page jump triggered by a GPO
  | "peerSync" // ambient: peer-server state echoes nothing else claimed
  | "network" // ambient: networking-layer housekeeping
  | "vlayer" // ambient: vLayer notifications
  | "ember" // ambient: Ember+ consumer acks
  | "other" // ambient: anything unrecognised
  | "system";

/** Ambient buckets for unattributed chatter. They never become match targets. */
const BACKGROUND = new Set<GroupKind>(["peerSync", "network", "vlayer", "ember", "other"]);

export interface Group {
  id: string;
  seq: number;
  kind: GroupKind;
  ambient: boolean;
  key?: string;
  entries: LogEntry[];
  /** Total entries ever added (entries[] is capped). */
  count: number;
  lines: number;
  start: number;
  end: number;
  /** Latest timestamp of the event's own actions (excludes delayed device confirmations). */
  actionEnd: number;
  open: boolean;
  untangled: boolean;
  rev: number;
  file: string;
  tags: Set<string>;
  entities: Set<string>;
}

const MAX_GROUPS = 4000;
const MAX_ENTRIES_PER_GROUP = 4000;
/** A causal event stays open this long (log time) after its last entry — device confirmations arrive ~3s late. */
const CAUSAL_IDLE_MS = 6000;
const TALLY_BURST_MS = 40;
/** A GPI release (input back to False) belongs to the activation if it comes within this long. */
const GPI_HOLD_MS = 30_000;
/** Same GPI reported twice (locally + forwarded from the partner server). */
const GPI_DUPLICATE_MS = 100;
const INPUT_RE = /' I:(\d+)(?: "(.*?)")? = (\w+)/;

const AMBIENT: Record<string, { gap: number; span: number }> = {
  gpo: { gap: 2000, span: 30_000 },
  retry: { gap: 5000, span: 60_000 },
  conn: { gap: 15_000, span: 120_000 },
  confirm: { gap: 3000, span: 30_000 },
  peerSync: { gap: 5000, span: 60_000 },
  // Sparse housekeeping (e.g. the same "incorrect device" complaint every few minutes): fold more.
  network: { gap: 120_000, span: 600_000 },
  vlayer: { gap: 5000, span: 60_000 },
  ember: { gap: 5000, span: 60_000 },
  other: { gap: 5000, span: 60_000 },
  system: { gap: 10_000, span: 60_000 },
};

const REF_RE = /[AB]#(\d+)-\d+/g;

export class Grouper {
  /** Keeps event ids unique across servers. */
  idPrefix = "";
  private groups = new Map<string, Group>();
  private tagIndex = new Map<string, Group>();
  private entityIndex = new Map<string, Group>();
  private ambientByKey = new Map<string, Group>();
  private buttonByKey = new Map<string, Group>();
  /** Open tally burst per input family ("SWR S1 Red Tally-"), so different kinds never merge. */
  private lastTally = new Map<string, { group: Group; ts: number }>();
  /** Open GPI event per input name. */
  private gpiByInput = new Map<string, Group>();
  private lastFormat: Group | null = null;
  private lastGroup: Group | null = null;
  private nextId = 1;
  private dirty = new Set<Group>();
  private logNow = 0;
  file = "";

  add(e: LogEntry) {
    if (e.ts > this.logNow) this.logNow = e.ts;
    const g = this.place(e);
    this.append(g, e);
  }

  /** Close groups that have been idle (in log time, or wall time if the stream is quiet). */
  sweep(extraMs = 0) {
    const now = this.logNow + extraMs;
    for (const g of this.groups.values()) {
      if (!g.open) continue;
      const idle = g.ambient ? AMBIENT[g.kind]?.gap ?? 5000 : CAUSAL_IDLE_MS;
      const span = g.ambient ? AMBIENT[g.kind]?.span ?? 60_000 : Infinity;
      if (now - g.end > idle || g.end - g.start > span) this.close(g);
    }
  }

  closeAll() {
    for (const g of this.groups.values()) if (g.open) this.close(g);
    // A new file can start earlier in time (demo seeks, clock changes); restart the log clock.
    this.logNow = 0;
    this.lastTally.clear();
    this.gpiByInput.clear();
    this.lastFormat = null;
    this.lastGroup = null;
    this.ambientByKey.clear();
    this.buttonByKey.clear();
  }

  drainDirty(): Group[] {
    const out = [...this.dirty];
    this.dirty.clear();
    return out;
  }

  get(id: string) {
    return this.groups.get(id);
  }

  recent(n: number): Group[] {
    const all = [...this.groups.values()];
    return all.slice(Math.max(0, all.length - n));
  }

  ofKind(kind: GroupKind): Group[] {
    return [...this.groups.values()].filter((g) => g.kind === kind);
  }

  clear() {
    this.groups.clear();
    this.tagIndex.clear();
    this.entityIndex.clear();
    this.closeAll();
  }

  // ---------------------------------------------------------------------------

  private place(e: LogEntry): Group {
    // 1. Explicit cause.
    if (e.parent) {
      const g = this.tagIndex.get(e.parent);
      // A background entry that turns out to cause something is really a trigger:
      // lift it out of the background bucket into an event of its own.
      if (g && BACKGROUND.has(g.kind) && e.kind !== "sync") return this.promote(g, e.parent, e);
      if (g) return g;
    }
    // 2. References to sub-steps of a recent event.
    const ref = this.findByRef(e);
    if (ref) return ref;

    // 3. Kind-specific rules.
    switch (e.kind) {
      case "banner":
        return this.newGroup("system", e);
      case "time":
        return this.ambient("system", "system", e);
      case "buttonPress":
        return this.newGroup("panel", e, buttonKey(e));
      case "buttonRelease": {
        const key = buttonKey(e);
        const g = this.buttonByKey.get(key);
        if (g && g.open && e.ts - g.end < 10_000) return g;
        return this.newGroup("panel", e, key);
      }
      case "panelContext":
        return this.newGroup("panel", e);
      case "storage":
        return this.newGroup("storage", e);
      case "storedSignal":
      case "storedGpi":
        return this.newGroup("stored", e);
      case "tallyIn": {
        const input = inputOf(e);
        // Unnamed inputs (' I:12270 = False) arrive inside tally bursts: join whichever is open.
        if (input && !input.named) {
          for (const lt of this.lastTally.values()) {
            if (lt.group.open && Math.abs(e.ts - lt.ts) <= TALLY_BURST_MS) return lt.group;
          }
        }
        if (input?.named && !/tally/i.test(input.name)) return this.placeGpi(e, input);
        // Tally: one switcher transition flips several inputs within a few ms.
        const family = input ? input.name.replace(/\d+$/, "") : "";
        const lt = this.lastTally.get(family);
        if (lt && lt.group.open && Math.abs(e.ts - lt.ts) <= TALLY_BURST_MS) {
          lt.ts = e.ts;
          return lt.group;
        }
        const g = this.newGroup("tally", e);
        this.lastTally.set(family, { group: g, ts: e.ts });
        return g;
      }
      case "probel":
        return this.newGroup("probel", e);
      case "pageJump":
        return this.newGroup("pageJump", e);
      case "formatSource": {
        const g = this.newGroup("format", e);
        this.lastFormat = g;
        return g;
      }
      case "formatTarget": {
        const lf = this.lastFormat;
        if (lf && lf.open && e.ts - lf.end < 2000) return lf;
        const g = this.newGroup("format", e);
        this.lastFormat = g;
        return g;
      }
      case "gpoWarn":
        return this.ambient("gpo", "gpo", e);
      case "cpcRetry":
        return this.ambient("retry", "retry", e);
      case "conn":
        return this.ambient("conn", `conn:${endpointOf(e.head)}`, e);
      case "confirm":
        return this.matchConfirm(e) ?? this.ambient("confirm", "confirm", e);
      case "node":
      case "signal":
        return this.matchEntities(e) ?? this.newGroup(e.kind === "node" ? "node" : "signal", e);
      case "sync":
        return this.matchEntities(e) ?? this.ambient("peerSync", "peerSync", e);
      case "networking":
        return this.matchEntities(e) ?? this.ambient("network", "network", e);
      case "vlayer":
        return this.matchEntities(e) ?? this.ambient("vlayer", "vlayer", e);
      case "gadget":
        return this.matchEntities(e) ?? this.ambient("ember", "ember", e);
      default:
        return this.matchEntities(e) ?? this.ambient("other", "other", e);
    }
  }

  /**
   * A GPI input: activation starts an event; whatever it triggers joins via parent links; the
   * partner server's copy and the release (back to False) join by input name.
   */
  private placeGpi(e: LogEntry, input: { name: string; state: string }): Group {
    const g = this.gpiByInput.get(input.name);
    if (g && g.open) {
      const lastInput = [...g.entries].reverse().find((x) => x.kind === "tallyIn");
      const lastState = lastInput ? inputOf(lastInput)?.state : undefined;
      if (e.ts - g.end <= GPI_DUPLICATE_MS && lastState === input.state) return g;
      if (input.state !== "True" && e.ts - g.start <= GPI_HOLD_MS) return g;
    }
    const ng = this.newGroup("gpi", e);
    this.gpiByInput.set(input.name, ng);
    return ng;
  }

  private promote(bucket: Group, tag: string, e: LogEntry): Group {
    const idx = bucket.entries.findIndex((x) => x.tag === tag);
    const kind: GroupKind = e.kind === "storedSignal" || e.kind === "storedGpi" ? "stored" : e.kind === "node" ? "node" : "signal";
    if (idx < 0) return this.newGroup(kind, e);
    const [trigger] = bucket.entries.splice(idx, 1);
    bucket.count--;
    bucket.lines -= 1 + trigger.body.length;
    bucket.tags.delete(tag);
    bucket.rev++;
    this.dirty.add(bucket);
    const g = this.newGroup(kind, trigger);
    this.append(g, trigger);
    return g;
  }

  private findByRef(e: LogEntry): Group | null {
    for (const line of e.body) {
      if (!line.includes("#")) continue;
      REF_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = REF_RE.exec(line))) {
        const tag = m[0].slice(0, m[0].indexOf("-"));
        if (tag === e.tag) continue;
        const g = this.tagIndex.get(tag);
        if (g && !g.ambient && this.isOpen(g, e.ts)) return g;
      }
    }
    return null;
  }

  private matchEntities(e: LogEntry): Group | null {
    const ents = entitiesOf(e);
    let best: Group | null = null;
    let bestScore = 0;
    for (const name of ents) {
      const g = this.entityIndex.get(name);
      if (!g || !this.isOpen(g, e.ts)) continue;
      // Prefer discrete events over ambient buckets, then the most recently active.
      const score = (g.ambient ? 1 : 100) + g.end / 1e13;
      if (score > bestScore) {
        best = g;
        bestScore = score;
      }
    }
    return best;
  }

  private matchConfirm(e: LogEntry): Group | null {
    // Confirmations carry the time of the action they confirm: the newest discrete event whose
    // own actions span that time wins. Fall back to the signal name.
    const t = e.origTs;
    if (t != null) {
      const recent = this.recent(80);
      for (let i = recent.length - 1; i >= 0; i--) {
        const g = recent[i];
        if (g.ambient || !g.open) continue;
        if (t >= g.start - 5 && t <= g.actionEnd + 50) return g;
      }
    }
    return this.matchEntities(e);
  }

  private isOpen(g: Group, ts: number) {
    if (!this.groups.has(g.id)) return false;
    const idle = g.ambient ? AMBIENT[g.kind]?.gap ?? 5000 : CAUSAL_IDLE_MS;
    return g.open && ts - g.end <= idle;
  }

  private ambient(kind: GroupKind, key: string, e: LogEntry): Group {
    const g = this.ambientByKey.get(key);
    const cfg = AMBIENT[kind];
    if (g && g.open && e.ts - g.end <= cfg.gap && e.ts - g.start <= cfg.span) return g;
    if (g && g.open) this.close(g);
    const ng = this.newGroup(kind, e, key, true);
    this.ambientByKey.set(key, ng);
    return ng;
  }

  private newGroup(kind: GroupKind, e: LogEntry, key?: string, ambient = false): Group {
    const seq = this.nextId++;
    const g: Group = {
      id: `${this.idPrefix}${Date.now().toString(36)}-${seq.toString(36)}`,
      seq,
      kind,
      ambient,
      key,
      entries: [],
      count: 0,
      lines: 0,
      start: e.ts,
      end: e.ts,
      actionEnd: e.ts,
      open: true,
      untangled: false,
      rev: 0,
      file: this.file,
      tags: new Set(),
      entities: new Set(),
    };
    this.groups.set(g.id, g);
    if (kind === "panel" && key) this.buttonByKey.set(key, g);
    this.evict();
    return g;
  }

  private append(g: Group, e: LogEntry) {
    // Concurrency bookkeeping: did this event's lines interleave with another live event?
    const prev = this.lastGroup;
    if (prev && prev !== g && !prev.ambient && !g.ambient && prev.open && g.count > 0) {
      g.untangled = true;
      prev.untangled = true;
      this.dirty.add(prev);
    }
    this.lastGroup = g;

    if (g.entries.length < MAX_ENTRIES_PER_GROUP) g.entries.push(e);
    g.count++;
    g.lines += 1 + e.body.length;
    if (e.ts < g.start) g.start = e.ts;
    if (e.ts > g.end) g.end = e.ts;
    if (e.kind !== "confirm" && e.ts > g.actionEnd) g.actionEnd = e.ts;
    g.open = true;
    g.rev++;
    if (e.tag) {
      g.tags.add(e.tag);
      this.tagIndex.set(e.tag, g);
    }
    // Background buckets never become match targets (they'd swallow everything), and names
    // seen only in a delayed confirmation shouldn't pull later confirmations into this event.
    if (!BACKGROUND.has(g.kind) && e.kind !== "confirm") {
      for (const name of entitiesOf(e)) {
        g.entities.add(name);
        this.entityIndex.set(name, g);
      }
    }
    this.dirty.add(g);
  }

  private close(g: Group) {
    g.open = false;
    g.rev++;
    this.dirty.add(g);
    if (g.key && this.ambientByKey.get(g.key) === g) this.ambientByKey.delete(g.key);
    if (g.key && this.buttonByKey.get(g.key) === g) this.buttonByKey.delete(g.key);
  }

  private evict() {
    while (this.groups.size > MAX_GROUPS) {
      const oldest = this.groups.values().next().value as Group;
      this.groups.delete(oldest.id);
      for (const t of oldest.tags) if (this.tagIndex.get(t) === oldest) this.tagIndex.delete(t);
      for (const n of oldest.entities) if (this.entityIndex.get(n) === oldest) this.entityIndex.delete(n);
      if (oldest.key && this.ambientByKey.get(oldest.key) === oldest) this.ambientByKey.delete(oldest.key);
    }
  }
}

// -----------------------------------------------------------------------------

const QUOTED_RE = /"([^"]{2,80})"/g;
const ANGLE_RE = /<([^<>]{2,80})>/g;
const BRACE_RE = /\{(?:Signal: |GP-I\/O: )?([^{}:]{2,80})\}/g;

/**
 * Names of signals / devices an entry talks about. Only route-ish lines are used, and
 * "=" lines (other existing routes that happen to share a source) are skipped so
 * unrelated events don't get chained together.
 */
export function entitiesOf(e: LogEntry): string[] {
  if (e.kind === "buttonPress" || e.kind === "buttonRelease" || e.kind === "banner") return [];
  const out = new Set<string>();
  const scan = (s: string) => {
    for (const re of [QUOTED_RE, ANGLE_RE, BRACE_RE]) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(s))) out.add(m[1].trim());
    }
  };
  if (e.kind === "confirm") {
    const m = /\{Signal: ([^}]+)\}/.exec(e.head);
    if (m) out.add(m[1].trim());
    return [...out];
  }
  if (e.kind === "conn" || e.kind === "gpoWarn") return [];
  if (e.head.startsWith("{") || e.head.includes("<") || e.head.includes('"')) scan(e.head);
  for (const line of e.body) {
    const t = line.trimStart();
    if (t.startsWith("=")) continue;
    if (t.includes("<-") || t.includes("<=") || t.includes("' I:") || t.includes("' O:")) scan(t);
  }
  return [...out];
}

function inputOf(e: LogEntry) {
  for (const l of e.body) {
    const m = INPUT_RE.exec(l);
    if (m) return { name: m[2] ?? `I:${m[1]}`, named: m[2] != null, state: m[3] };
  }
  return null;
}

function buttonKey(e: LogEntry) {
  const m = /^(\S+) .*?\{ButtonCache: ([^}]*)\}/.exec(e.head);
  return m ? `btn:${m[1]}:${m[2]}` : `btn:${e.head}`;
}

export function endpointOf(head: string) {
  const m = /(\d{1,3}(?:\.\d{1,3}){3}:\d+)/.exec(head);
  if (!m) return head.slice(0, 40);
  const [ip, port] = m[1].split(":");
  return `${ip.split(".").map((o) => String(+o)).join(".")}:${+port}`;
}
