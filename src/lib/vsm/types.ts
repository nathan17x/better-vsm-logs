// Shared types for the VSM log pipeline: raw lines -> entries -> event groups.

/** One logical log entry: a header line (`@HH:MM:SS.mmm A#…` or `=== …`) plus its continuation lines. */
export interface LogEntry {
  /** Monotonic ingest order (unique per process). */
  seq: number;
  /** VSM wall-clock time as written in the log, encoded as UTC ms (format with timeZone: "UTC"). */
  ts: number;
  /** "HH:MM:SS.mmm" exactly as written. */
  time: string;
  /** Entry tag without sub-index, e.g. "A#01360168". Empty for banner lines. */
  tag: string;
  /** Tag of the entry that caused this one (the `A#…` after `[Et:…]`), if any. */
  parent?: string;
  /** Header text after the tag / timing / parent prefixes. */
  head: string;
  /** The header line exactly as written. */
  header: string;
  /** Continuation lines (tabs preserved, CR stripped). */
  body: string[];
  /** Classification of the header. */
  kind: EntryKind;
  /** For delayed Success/Failure confirmations: the original action time embedded in the header. */
  origTs?: number;
}

export type EntryKind =
  | "banner"
  | "buttonPress"
  | "buttonRelease"
  | "panelContext"
  | "storedSignal"
  | "storedGpi"
  | "storage"
  | "node"
  | "signal"
  | "tallyIn"
  | "gpoWarn"
  | "conn"
  | "sync"
  | "gadget"
  | "networking"
  | "internalSync"
  | "confirm"
  | "vlayer"
  | "formatSource"
  | "formatTarget"
  | "cpcRetry"
  | "probel"
  | "pageJump"
  | "time"
  | "unknown";

export type Category =
  | "route"
  | "gpiRoute"
  | "storageGroup"
  | "panel"
  | "tally"
  | "gpi"
  | "warning"
  | "connection"
  | "format"
  | "error"
  | "device"
  | "probel"
  | "pageJump"
  | "peerSync"
  | "network"
  | "vlayer"
  | "ember"
  | "unclassified"
  | "system";

export interface RouteChange {
  dest: string;
  source: string;
}

/** What the browser gets for each event (no raw lines — those are fetched on expand). */
export interface EventSummary {
  id: string;
  /** Creation order — the UI sorts by this (log time can jump backwards on rotation / demo seeks). */
  seq: number;
  category: Category;
  title: string;
  /** Set when the title is a route ("Route", "GPI route"); the UI lays it out as label · source → target. */
  routeLabel?: string;
  subtitle?: string;
  /** Short bullet points shown when expanded, above the raw log. */
  details: string[];
  routes: RouteChange[];
  start: number;
  end: number;
  entryCount: number;
  lineCount: number;
  /** Still accepting entries. */
  open: boolean;
  hasError: boolean;
  /** Entries of this event were interleaved with another concurrent event in the raw file. */
  untangled: boolean;
  /** Background / ambient bucket rather than a discrete action. */
  ambient: boolean;
  /** Increments on every change so the client can refetch raw lines. */
  rev: number;
  file: string;
}

export interface TailerStatus {
  dir: string;
  file: string | null;
  offset: number;
  size: number;
  lastPollAt: number | null;
  lastDataAt: number | null;
  error: string | null;
  bytesTotal: number;
  entriesTotal: number;
  pollMs: number;
  /** Log time of the first entry in the current file. */
  fileStart: number | null;
}

export const SERVER_IDS = ["primary", "secondary"] as const;
export type ServerId = (typeof SERVER_IDS)[number];
/** Where events come from: a configured server, or a local folder / the demo replayer. */
export type SourceId = ServerId | "local" | "demo";

/** One server on the config page. The password itself never leaves the server. */
export interface ServerSettings {
  address: string;
  folder: string;
  username: string;
  hasPassword: boolean;
}

export interface SourceInfo {
  id: SourceId;
  label: string;
  /** "stopped": the login was refused, so it waits for new settings. */
  state: "connecting" | "ok" | "error" | "stopped";
  error: string | null;
  file: string | null;
}

/** A log that can be opened from the History list. */
export interface HistoryFile {
  /** Path inside the log folder, "/"-separated. */
  file: string;
  /** The log's own name, the same after it has been moved or compressed. */
  log: string;
  size: number;
  written: number;
  /** The one being followed live. */
  active: boolean;
}

export type HistoryPage =
  | { state: "loading"; progress: number }
  | {
      state: "ready";
      file: string;
      active: boolean;
      /** Too big to load whole: this is only the end of it. */
      truncated: boolean;
      first: number;
      last: number;
      total: number;
      /** How many events match the filters. */
      matching: number;
      counts: Partial<Record<Category, number>>;
      /** Matching events over time, from `first` to `last` in equal steps. */
      histogram: number[];
      /** Newest first. */
      events: EventSummary[];
      hasOlder: boolean;
      hasNewer: boolean;
      /** The event at the requested time. */
      anchor: string | null;
      /** The logs before and after this one. */
      older: string | null;
      newer: string | null;
    };

/** Result of "Test connection". */
export interface TestResult {
  ok: boolean;
  message: string;
  file?: string;
  size?: number;
  lastEntry?: string;
}
