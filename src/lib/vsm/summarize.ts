import type { Group } from "./grouper";
import { endpointOf } from "./grouper";
import type { Category, EventSummary, LogEntry, RouteChange } from "./types";

const ROUTE_LINE_RE = /^\s*>>\s+(.+?) <= (.+?)(?:, pseudo:.*)?$/;
// {ButtonCache: 102:"VIDEO 402", "Layout "Zero"", 1-"HOME", #0; Signal Source}
// {ButtonCache: 130:"TD-PIP TARGETS", "Layout "Zero"", Page 1, #25; Signal Target}
const BUTTON_RE = /\{ButtonCache: (\d+):"(.*?)", "Layout "(.*?)"", (?:(\d+)-"(.*?)"|Page (\d+)), #(\d+); (.*?)\}/;
const LOAD_RE = /Load: \{Storage Disk: (.*)\}/;
const STORAGE_HEAD_RE = /^\{Storage Disk: (.*)\}/;
// (06:37:13.495) ' I:10061 "SWR S1 Red Tally-61" = True   — the name is sometimes missing: ' I:12270 = False
const IO_LINE_RE = /' ([IO]):(\d+)(?: "(.*?)")? = (\w+)/;
/** IO_LINE_RE match with [3] always filled (unnamed inputs become "I:12270"). */
function ioLine(l: string) {
  const m = IO_LINE_RE.exec(l);
  if (m && m[3] == null) m[3] = `${m[1]}:${m[2]}`;
  return m;
}
const NODE_RE = /^\{Node: "(.*?)" « "(.*?)"\}/;
const SIGNAL_HEAD_RE = /^\{(?:Signal|GP-I\/O): (.*?)\}/;
const GPO_RE = /loss of GPO (high|low) state on \{GP-I\/O: O:\d+ "(.*?)"\}/;
const STORED_GPI_RE = /^\{StoredGPI: (.*?)\}/;

export function summarize(g: Group): EventSummary {
  const base = {
    id: g.id,
    seq: g.seq,
    start: g.start,
    end: g.end,
    entryCount: g.count,
    lineCount: g.lines,
    open: g.open,
    untangled: g.untangled,
    ambient: g.ambient,
    rev: g.rev,
    file: g.file,
  };
  const s = describe(g);
  const failures = g.entries.filter((e) => e.kind === "confirm" && e.head.includes("- Failure:"));
  const confirms = g.entries.filter((e) => e.kind === "confirm" && e.head.includes("- Success:"));
  const details = [...s.details];
  if (!g.ambient || g.kind === "confirm") {
    if (confirms.length && g.kind !== "confirm") details.push(`${confirms.length} device write${confirms.length === 1 ? "" : "s"} confirmed`);
    for (const f of failures.slice(0, 8)) details.push(`✕ ${describeConfirm(f)}`);
    if (failures.length > 8) details.push(`… ${failures.length - 8} more failures`);
  }
  // A flapping source is a problem even when the entry was linked to a route or another event.
  const flapping = g.entries.filter(isFlapping);
  if (g.kind !== "format") for (const f of flapping.slice(0, 8)) details.push(`✕ Flapping format: ${formatSender(f.head).sender}`);
  const hasError = s.hasError || failures.length > 0 || flapping.length > 0;
  return { ...base, ...s, details, hasError };
}

interface Description {
  category: Category;
  title: string;
  /** Set when the title is a route ("Route", "GPI route"); the UI then lays it out in columns. */
  routeLabel?: string;
  subtitle?: string;
  details: string[];
  routes: RouteChange[];
  hasError: boolean;
}

function describe(g: Group): Description {
  switch (g.kind) {
    case "panel":
    case "storage":
    case "stored":
      return describeAction(g);
    case "tally":
      return describeTally(g);
    case "gpi":
      return describeGpi(g);
    case "node":
    case "signal":
      return describeSignal(g);
    case "format":
      return describeFormat(g);
    case "gpo":
      return describeGpo(g);
    case "retry":
      return describeRetry(g);
    case "conn":
      return describeConn(g);
    case "confirm":
      return describeConfirmBucket(g);
    case "system":
      return describeSystem(g);
    case "probel":
      return describeProbel(g);
    case "pageJump":
      return describePageJump(g);
    case "peerSync":
      return describePeerSync(g);
    case "network":
      return describeNetwork(g);
    case "vlayer":
      return describeVlayer(g);
    case "ember":
      return describeEmber(g);
    default:
      return describeOther(g);
  }
}

// --- Panel buttons, routes and storage groups ----------------------------------------

function routesOf(entries: LogEntry[]): RouteChange[] {
  const seen = new Set<string>();
  const out: RouteChange[] = [];
  for (const e of entries) {
    for (const line of e.body) {
      const m = ROUTE_LINE_RE.exec(line);
      if (!m) continue;
      const r = { dest: clean(m[1]), source: clean(m[2]) };
      const k = `${r.dest}\u0000${r.source}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(r);
    }
  }
  return out;
}

function describeAction(g: Group): Description {
  const press = g.entries.find((e) => e.kind === "buttonPress" || e.kind === "buttonRelease");
  const btn = press ? BUTTON_RE.exec(press.head) : null;
  const ctx = g.entries.find((e) => e.kind === "panelContext");
  const routes = routesOf(g.entries);
  const details: string[] = [];

  // Storage group recall?
  let storage: string | null = null;
  for (const e of g.entries) {
    const m = e.kind === "storage" ? STORAGE_HEAD_RE.exec(e.head) : null;
    if (m) storage = m[1];
    for (const l of e.body) {
      const lm = LOAD_RE.exec(l);
      if (lm) storage = lm[1];
    }
  }
  const gpioSets = g.entries
    .filter((e) => e.kind === "storedGpi")
    .map((e) => {
      const io = e.body.map((l) => ioLine(l)).find(Boolean);
      const name = STORED_GPI_RE.exec(e.head)?.[1] ?? e.head;
      return io ? `GPIO ${io[3]} → ${io[4]}` : name;
    });

  const b = btn
    ? { panelId: btn[1], panel: btn[2].trim(), page: btn[4] ? (btn[5] === `Page ${btn[4]}` ? btn[4] : `${btn[4]} ${btn[5]}`) : btn[6], no: btn[7], type: btn[8] }
    : null;
  let subtitle: string | undefined;
  if (b) subtitle = `Panel ${b.panelId} "${b.panel}" · page ${b.page} · button #${b.no} · ${b.type}`;
  else if (ctx) subtitle = ctx.head.replace(/^\{PanelContext: /, "").replace(/\}$/, "");

  // "$panel.sr1_ID-130" style destinations are panel-internal selections, not crosspoints.
  const selections = routes.filter((r) => r.dest.startsWith("$"));
  const realRoutes = routes.filter((r) => !r.dest.startsWith("$"));
  details.push(...selections.map((r) => `panel selection ${r.dest} = ${r.source}`));
  if (storage) {
    const parts = storage.split(" · ").map((s) => s.trim()).filter(Boolean);
    const name = parts[parts.length - 1] ?? storage;
    details.unshift(`Storage group: ${parts.filter((p) => !p.startsWith("_")).join(" › ")}`);
    details.push(...gpioSets);
    const bits = [realRoutes.length && `${realRoutes.length} route${realRoutes.length === 1 ? "" : "s"}`, gpioSets.length && `${gpioSets.length} GPIO`]
      .filter(Boolean)
      .join(", ");
    return {
      category: "storageGroup",
      title: `Storage group "${name}"${bits ? ` · ${bits}` : ""}`,
      subtitle,
      details,
      routes: realRoutes,
      hasError: false,
    };
  }

  if (realRoutes.length) {
    details.push(...gpioSets);
    return {
      category: "route",
      title: `Route ${arrow(realRoutes[0])}${more(realRoutes)}`,
      routeLabel: "Route",
      subtitle,
      details,
      routes: realRoutes,
      hasError: false,
    };
  }

  details.push(...gpioSets);
  let title = b ? `Button #${b.no} on "${b.panel}" (${b.type})` : "Panel action";
  if (selections.length) {
    const what = b?.type.toLowerCase().includes("target") ? "target" : "source";
    title = `Select ${what} ${uniq(selections.map((r) => r.source)).join(", ")}${b ? ` on "${b.panel}"` : ""}`;
  }
  return {
    category: "panel",
    title,
    subtitle,
    details,
    routes,
    hasError: false,
  };
}

// --- Tally / GPI inputs -------------------------------------------------------

function describeTally(g: Group): Description {
  // Input changes keyed by entry tag, so the signals they drove ({Signal: CCU 4}) can be attached.
  const byTag = new Map<string, { name: string; state: string; signals: Set<string>; outs: string[] }>();
  for (const e of g.entries) {
    if (e.kind !== "tallyIn") continue;
    for (const l of e.body) {
      const m = ioLine(l);
      if (m && m[1] === "I") byTag.set(e.tag, { name: m[3], state: m[4], signals: new Set(), outs: [] });
    }
  }
  const nodes: string[] = [];
  for (const e of g.entries) {
    const target = e.parent ? byTag.get(e.parent) : undefined;
    if (e.kind === "signal") {
      const sig = signalName(e.head);
      if (target && sig) target.signals.add(sig);
      for (const l of e.body) {
        const m = ioLine(l);
        if (m && m[1] === "O" && target) target.outs.push(`${m[3]}=${m[4]}`);
      }
    } else if (e.kind === "node") {
      const m = NODE_RE.exec(e.head);
      if (m) nodes.push(`${m[2]} → ${m[1]}`);
    }
  }
  // The same input is often reported twice (locally and forwarded from the partner server):
  // merge by input name, last state wins.
  const inputs = new Map<string, { name: string; state: string; signals: Set<string>; outs: string[] }>();
  for (const i of byTag.values()) {
    const prev = inputs.get(i.name);
    if (prev) {
      prev.state = i.state;
      i.signals.forEach((s) => prev.signals.add(s));
      prev.outs.push(...i.outs);
    } else inputs.set(i.name, { ...i, signals: new Set(i.signals), outs: [...i.outs] });
  }
  const list = [...inputs.values()];
  const isTally = list.some((i) => /tally/i.test(i.name));
  const label = (i: (typeof list)[number]) => (i.signals.size ? [...i.signals].join(", ") : shortInput(i.name));
  // If some inputs drove named signals (CCU 4), only name those in the title.
  const shown = list.some((i) => i.signals.size) ? list.filter((i) => i.signals.size) : list;
  const ons = uniq(shown.filter((i) => i.state === "True").map(label));
  const offs = uniq(shown.filter((i) => i.state !== "True").map(label));
  const parts = [ons.length && `${ons.join(", ")} on`, offs.length && `${offs.join(", ")} off`].filter(Boolean);
  const colour = list.map((i) => /\b(Red|Green)\b/i.exec(i.name)?.[1]).find(Boolean);

  const details = list.map(
    (i) => `${i.name} = ${i.state}${i.signals.size ? ` → ${[...i.signals].join(", ")}` : ""}${i.outs.length ? ` (${uniq(i.outs).join(", ")})` : ""}`,
  );
  details.push(...uniq(nodes).map((n) => `GPI node ${n}`));
  return {
    category: isTally ? "tally" : "gpi",
    title: `${isTally ? `${colour ?? ""} tally`.trim() : "GPI"}: ${parts.join(" · ") || "change"}`,
    subtitle: `${list.length} input${list.length === 1 ? "" : "s"}${nodes.length ? ` · ${uniq(nodes).length} GPI node trigger${uniq(nodes).length === 1 ? "" : "s"}` : ""}`,
    details,
    routes: [],
    hasError: false,
  };
}

/** `{Signal: CCU 4}` -> "CCU 4", `{GP-I/O: O:08008 "RCP TAP 8"}` -> "RCP TAP 8". */
function signalName(head: string) {
  const raw = SIGNAL_HEAD_RE.exec(head)?.[1];
  if (!raw) return undefined;
  return /"(.*?)"/.exec(raw)?.[1] ?? raw;
}

/** "SWR S1 Red Tally-52" -> "S1 Red 52" */
function shortInput(name: string) {
  return name.replace(/^SWR /, "").replace(/ Tally-/, " ");
}

function uniq<T>(a: T[]) {
  return [...new Set(a)];
}

// --- GPI inputs and what they trigger ----------------------------------------------

function describeGpi(g: Group): Description {
  const changes: { ts: number; name: string; state: string }[] = [];
  const triggered = new Set<string>();
  for (const e of g.entries) {
    if (e.kind === "tallyIn") {
      for (const l of e.body) {
        const m = ioLine(l);
        if (m && m[1] === "I") changes.push({ ts: e.ts, name: m[3], state: m[4] });
      }
    } else if (e.kind === "signal" || e.kind === "node") {
      const sig = e.kind === "node" ? NODE_RE.exec(e.head)?.[1] : signalName(e.head);
      if (sig) triggered.add(sig);
    }
  }
  // Partner-server duplicates: keep only real transitions.
  const transitions = changes.filter((c, i) => i === 0 || c.state !== changes[i - 1].state);
  const input = transitions[0]?.name ?? "GPI";
  const on = transitions.find((c) => c.state === "True");
  const off = on && transitions.find((c) => c.ts >= on.ts && c.state !== "True");
  const held = on && off ? ` · held ${fmtMs(off.ts - on.ts)}` : "";
  const via = triggered.size ? ` → ${[...triggered].join(", ")}` : "";
  const routes = routesOf(g.entries);
  const storage = storageOf(g.entries);
  const details = [
    ...transitions.map((c) => `${input} = ${c.state} at ${fmtClock(c.ts)}`),
  ];

  if (routes.length || storage) {
    const first = routes[0];
    const name = storage ? storage.split(" · ").pop()!.trim() : null;
    if (storage) details.unshift(`Storage group: ${storage.split(" · ").filter((p) => !p.startsWith("_")).join(" › ")}`);
    return {
      category: "gpiRoute",
      title: name
        ? `GPI storage group "${name}"${routes.length ? ` · ${routes.length} route${routes.length === 1 ? "" : "s"}` : ""}`
        : `GPI route ${arrow(first)}${more(routes)}`,
      routeLabel: name ? undefined : "GPI route",
      subtitle: `triggered by GPI ${input}${via}${held}`,
      details,
      routes,
      hasError: false,
    };
  }
  const state = transitions.length > 1 ? "pulse" : on ? "on" : "off";
  return {
    category: "gpi",
    title: `GPI ${input} ${state}${via}`,
    subtitle: held ? held.slice(3) : undefined,
    details,
    routes,
    hasError: false,
  };
}

function storageOf(entries: LogEntry[]): string | null {
  let storage: string | null = null;
  for (const e of entries) {
    const m = e.kind === "storage" ? STORAGE_HEAD_RE.exec(e.head) : null;
    if (m) storage = m[1];
    for (const l of e.body) {
      const lm = LOAD_RE.exec(l);
      if (lm) storage = lm[1];
    }
  }
  return storage;
}

function fmtMs(ms: number) {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

function fmtClock(ts: number) {
  return new Date(ts).toISOString().slice(11, 23);
}

function describeSignal(g: Group): Description {
  const first = g.entries[0];
  const node = NODE_RE.exec(first.head);
  if (node) {
    return {
      category: "gpi",
      title: `GPI node ${node[2]} → ${node[1]}`,
      details: [],
      routes: routesOf(g.entries),
      hasError: false,
    };
  }
  const sig = signalName(first.head) ?? first.head;
  const outs = g.entries.flatMap((e) => e.body.map((l) => ioLine(l)).filter(Boolean).map((m) => `${m![3]} = ${m![4]}`));
  const routes = routesOf(g.entries);
  const isGpio = first.head.startsWith("{GP-I/O:");
  if (isGpio && routes.length) {
    return {
      category: "gpiRoute",
      title: `GPI route ${arrow(routes[0])}${more(routes)}`,
      routeLabel: "GPI route",
      subtitle: `triggered by GPI action ${sig}${first.head.includes("[from ") ? ` (${/\[from (\S+)\]/.exec(first.head)?.[1]})` : ""}`,
      details: outs,
      routes,
      hasError: false,
    };
  }
  return {
    category: routes.length ? "route" : "gpi",
    title: routes.length ? `Route ${arrow(routes[0])}${more(routes)}` : `Signal ${sig}${outs[0] ? `: ${outs[0]}` : ""}`,
    routeLabel: routes.length ? "Route" : undefined,
    subtitle: routes.length ? `via ${sig}` : undefined,
    details: outs,
    routes,
    hasError: false,
  };
}

// --- Format changes ------------------------------------------------------------

function describeFormat(g: Group): Description {
  const src = g.entries.find((e) => e.kind === "formatSource");
  const targets = new Set<string>();
  for (const e of g.entries) {
    const m = /fix-up started on \S+ for: (<.*>)/.exec(e.head);
    if (m) targets.add(clean(m[1]));
  }
  if (!src) {
    return {
      category: "format",
      title: `Format fix-up on ${targets.size} receiver${targets.size === 1 ? "" : "s"}`,
      details: [...targets],
      routes: [],
      hasError: false,
    };
  }
  const critical = src.head.startsWith("critical");
  const flapping = g.entries.some(isFlapping);
  const label = flapping ? "Flapping format" : critical ? "Critical format change" : "Format change";
  const { m, sender } = formatSender(src.head);
  const fmt = m ? formatShort(m[3]) : "";
  return {
    category: critical || flapping ? "error" : "format",
    title: `${label}: ${sender}${fmt ? ` → ${fmt}` : ""}`,
    subtitle: `${m?.[1] ?? ""}${targets.size ? ` · ${targets.size} receiver${targets.size === 1 ? "" : "s"} fixed up` : ""}`,
    details: [...targets].map((t) => `fix-up ${t}`),
    routes: [],
    hasError: critical || flapping,
  };
}

/** `"flapping" source format change detected {…} - …`: the format keeps changing back and forth. */
function isFlapping(e: LogEntry) {
  return e.kind === "formatSource" && /\bflapping\b/i.test(e.head.split("source format change")[0]);
}

function formatSender(head: string) {
  const m = /\{(.*?)\} - (<.*?>|".*?") - (.*)$/.exec(head);
  return { m, sender: m ? clean(m[2]) : "source" };
}

function formatShort(sdp: string) {
  const get = (k: string) => new RegExp(`${k}=([^;]+)`).exec(sdp)?.[1]?.trim();
  const h = get("height");
  const rate = get("exactframerate");
  const tcs = get("TCS");
  const fps = rate ? (rate.includes("/") ? (+rate.split("/")[0] / +rate.split("/")[1]).toFixed(2) : rate) : "";
  return [h && `${h}p${fps}`, tcs && tcs !== "UNSPECIFIED" ? tcs : get("colorimetry")].filter(Boolean).join(" ");
}

// --- Ambient buckets ------------------------------------------------------------

function describeGpo(g: Group): Description {
  const counts = new Map<string, number>();
  for (const e of g.entries) {
    const m = GPO_RE.exec(e.head);
    if (!m) continue;
    const k = `${m[2]} (${m[1]})`;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const names = [...counts.keys()];
  return {
    category: "warning",
    title: `GPO state warning ×${g.count}: ${names.slice(0, 3).join(", ")}${names.length > 3 ? ` +${names.length - 3}` : ""}`,
    subtitle: "Detected possible loss of GPO state",
    details: [...counts].map(([k, n]) => `${k} ×${n}`),
    routes: [],
    hasError: false,
  };
}

function describeRetry(g: Group): Description {
  const sigs = new Set<string>();
  for (const e of g.entries) {
    const m = /^\{Signal: (.*?)\} • cpc: retry/.exec(e.head);
    if (m) sigs.add(m[1]);
  }
  return {
    category: "warning",
    title: `Network connect retry: ${[...sigs].join(", ") || "signal"}`,
    subtitle: `${g.count} entries`,
    details: routesOf(g.entries).map(arrow),
    routes: [],
    hasError: false,
  };
}

function describeConn(g: Group): Description {
  const ep = endpointOf(g.entries[0]?.head ?? "");
  let errors = 0;
  let lastErr = "";
  let reconnects = 0;
  let disconnects = 0;
  for (const e of g.entries) {
    const err = / c Error: \S+ (.*)$/.exec(e.head);
    if (err) {
      errors++;
      lastErr = err[1];
    } else if (e.head.includes("Reconnecting")) reconnects++;
    else if (e.head.includes("Disconnect")) disconnects++;
  }
  const what = lastErr || (disconnects ? "disconnected" : reconnects ? "reconnecting" : g.entries[0]?.head.replace(/^\S+\s*/, "") ?? "");
  const tally = [errors && `${errors} error${errors === 1 ? "" : "s"}`, reconnects && `${reconnects} reconnect${reconnects === 1 ? "" : "s"}`, disconnects && `${disconnects} disconnect${disconnects === 1 ? "" : "s"}`]
    .filter(Boolean)
    .join(" · ");
  return {
    category: "connection",
    title: `${ep}: ${what}`,
    subtitle: tally || undefined,
    details: [],
    routes: [],
    hasError: errors > 0,
  };
}

function describeConfirm(e: LogEntry) {
  const sig = /\{Signal: ([^}]+)\}/.exec(e.head)?.[1];
  const attempted = /attempted "(.*?)"\s*$/.exec(e.head)?.[1];
  const path = /(?:Success|Failure): "(.*?)"/.exec(e.head)?.[1] ?? "";
  const short = path.split("•").filter(Boolean).slice(-2).join(" › ");
  return `${sig ?? "write"}${attempted ? ` → "${attempted}"` : ""}${short ? ` (${short})` : ""}`;
}

function describeConfirmBucket(g: Group): Description {
  const ok = g.entries.filter((e) => e.head.includes("- Success:")).length;
  const bad = g.entries.filter((e) => e.head.includes("- Failure:"));
  return {
    category: bad.length ? "error" : "device",
    title: `Device writes: ${ok} ok${bad.length ? ` · ${bad.length} failed` : ""}`,
    subtitle: "Delayed confirmations from devices",
    details: g.entries.slice(0, 12).filter((e) => e.head.includes("- Success:")).map((e) => `✓ ${describeConfirm(e)}`),
    routes: [],
    hasError: bad.length > 0,
  };
}

function describeSystem(g: Group): Description {
  const first = g.entries[0];
  if (first?.kind === "banner") {
    return {
      category: "system",
      title: first.head.replace(/\s+/g, " "),
      details: first.body.map((l) => l.trim()).filter(Boolean).slice(0, 20),
      routes: [],
      hasError: false,
    };
  }
  return {
    category: "system",
    title: "Time sync",
    subtitle: first?.head,
    details: [],
    routes: [],
    hasError: false,
  };
}

// --- External control ---------------------------------------------------------------

// {Layer: V:Pylon} [from 010.049.005.071:02000-Client [pro-bel, pro-bel SW-P-08]]
// {Layer: V:Pylon} [from vsm1b - 010.049.005.021:14000-Client [pro-bel, pro-bel SW-P-08]]
const PROBEL_RE = /^(?:\{Layer: (.*?)\} )?\[from (?:(\S+) - )?(\S+?)-Client \[pro-bel, (.*?)\]\]/;

function describeProbel(g: Group): Description {
  const head = g.entries.find((e) => e.kind === "probel");
  const m = head ? PROBEL_RE.exec(head.head) : null;
  const routes = routesOf(g.entries);
  const from = m ? `${endpointOf(m[3])} (${m[4]})` : "ProBel controller";
  const subtitle = [`from ${from}`, m?.[1] && `layer ${m[1]}`, m?.[2] && `via ${m[2]}`].filter(Boolean).join(" · ");
  return {
    category: "probel",
    title: routes.length ? `ProBel route ${arrow(routes[0])}${more(routes)}` : "ProBel command",
    routeLabel: routes.length ? "ProBel route" : undefined,
    subtitle,
    details: [],
    routes,
    hasError: false,
  };
}

// jump to "this" page on {PanelButton: 131:"TD PIP …", "Layout "Zero"", 1-"HOME", #82; Control}
//   triggered by {GP-I/O: O:40102 "131 - TD Panel Page Jump Return"} (Page: {PanelPage: …}, Mask: …)
const PAGE_JUMP_RE = /\{PanelButton: (\d+):"(.*?)", "Layout "(.*?)"", (?:(\d+)-"(.*?)"|Page (\d+)), #(\d+);.*?\} triggered by \{GP-I\/O: ([IO]:\d+)(?: "(.*?)")?\}/;

function describePageJump(g: Group): Description {
  const e = g.entries.find((x) => x.kind === "pageJump");
  const m = e ? PAGE_JUMP_RE.exec(e.head) : null;
  if (!m) return { category: "pageJump", title: "Panel page jump", subtitle: e?.head.slice(0, 120), details: [], routes: [], hasError: false };
  const [, panelNo, panel, , pageNo, pageName, pageOnly, button, io, ioName] = m;
  const page = pageName ? `page ${pageNo} ${pageName}` : `page ${pageOnly}`;
  return {
    category: "pageJump",
    title: `Panel ${panelNo} "${panel}" jumped to ${page}`,
    subtitle: `triggered by ${ioName ? `${io} "${ioName}"` : io} · button #${button}`,
    details: [],
    routes: [],
    hasError: false,
  };
}

// --- Background chatter (not attributable to an action) ------------------------------

function count(n: number, what: string) {
  return `${n} ${what}${n === 1 ? "" : "s"}`;
}

function tallyBy(entries: LogEntry[], key: (e: LogEntry) => string | undefined) {
  const m = new Map<string, number>();
  for (const e of entries) {
    const k = key(e);
    if (k) m.set(k, (m.get(k) ?? 0) + 1);
  }
  return [...m].sort((a, b) => b[1] - a[1]);
}

function listTop(rows: [string, number][], n = 4) {
  const shown = rows.slice(0, n).map(([k, c]) => (c > 1 ? `${k} ×${c}` : k));
  return rows.length > n ? `${shown.join(", ")} +${rows.length - n}` : shown.join(", ");
}

/** "- Server 010.049.014.092:08001 (SN -p---)": a peer server echoing state that no open event claimed. */
function describePeerSync(g: Group): Description {
  const servers = tallyBy(g.entries, (e) => {
    const m = /Server (\S+)/.exec(e.head);
    return m ? endpointOf(m[1]) : e.head.startsWith("[forwarded from") ? "forwarded" : undefined;
  });
  return {
    category: "peerSync",
    title: `Peer sync · ${count(g.count, "update")}`,
    subtitle: listTop(servers) || undefined,
    details: changesOf(g.entries),
    routes: [],
    hasError: false,
  };
}

/** "- Networking Layer: AUDIO NETWORK (cpc - device update [incorrect device])" */
function describeNetwork(g: Group): Description {
  const ops = tallyBy(g.entries, (e) => {
    const m = /Networking Layer: (.*?) \(cpc - (.*?)\)$/.exec(e.head);
    return m ? `${m[1].replace(/ NETWORK$/, "").toLowerCase()} ${m[2]}` : undefined;
  });
  const incorrect = g.entries.filter((e) => e.head.includes("[incorrect device]")).length;
  return {
    category: "network",
    title: incorrect ? `Network layer · ${count(incorrect, "incorrect device update")}` : `Network layer · ${count(g.count, "update")}`,
    subtitle: listTop(ops) || undefined,
    details: changesOf(g.entries),
    routes: [],
    hasError: false,
  };
}

/** "vLayer: Pylon" + "- A#…-0003 "WFM 402-1" - notify vLayer forward" */
function describeVlayer(g: Group): Description {
  const layers = tallyBy(g.entries, (e) => /^vLayer: (.*)$/.exec(e.head)?.[1]);
  const signals = tallyBy(
    g.entries.flatMap((e) => e.body.map((l) => ({ ...e, head: l }))),
    (e) => /"(.*?)" - notify vLayer/.exec(e.head)?.[1],
  );
  return {
    category: "vlayer",
    title: `vLayer ${layers.map(([k]) => k).join(", ") || "notification"} · ${count(g.count, "notification")}`,
    subtitle: signals.length ? `forwarded ${listTop(signals)}` : undefined,
    details: [],
    routes: [],
    hasError: false,
  };
}

/** "- 10.49.5.13:9133 (TCP) [VSM, Gadget Consumer (EmBER, Ember+)]": a device acknowledging a change. */
function describeEmber(g: Group): Description {
  const eps = tallyBy(g.entries, (e) => endpointOf(e.head));
  return {
    category: "ember",
    title: `Ember+ consumer · ${count(g.count, "ack")}`,
    subtitle: listTop(eps) || undefined,
    details: changesOf(g.entries),
    routes: [],
    hasError: false,
  };
}

function describeOther(g: Group): Description {
  const heads = tallyBy(g.entries, (e) => e.head.replace(/^-\s*/, "").slice(0, 60));
  return {
    category: "unclassified",
    title: `Unclassified · ${count(g.count, "entry")}`.replace("entrys", "entries"),
    subtitle: listTop(heads, 2) || undefined,
    details: [],
    routes: [],
    hasError: false,
  };
}

/** The "x <- y" connections mentioned in body lines, deduped, for the expanded view. */
function changesOf(entries: LogEntry[], max = 12): string[] {
  const seen = new Set<string>();
  for (const e of entries) {
    for (const l of e.body) {
      const m = /([<"{][^<>"{}]+[>"}]) <- ([<"{][^<>"{}]+[>"}])/.exec(l);
      if (m) seen.add(`${clean(m[2])} → ${clean(m[1])}`);
    }
  }
  const all = [...seen];
  return all.length > max ? [...all.slice(0, max), `… ${all.length - max} more`] : all;
}

/** Routes read source first, target second. */
function more(routes: RouteChange[]) {
  return routes.length > 1 ? ` (+${routes.length - 1} more)` : "";
}

function arrow(r: RouteChange) {
  return `${r.source} → ${r.dest}`;
}

function clean(s: string) {
  return s.trim().replace(/^["<{]/, "").replace(/["}>]$/, "").trim();
}

export function rawLines(g: Group): { seq: number; text: string }[] {
  const out: { seq: number; text: string }[] = [];
  const sorted = [...g.entries].sort((a, b) => a.seq - b.seq);
  for (const e of sorted) {
    out.push({ seq: e.seq, text: e.header });
    for (const l of e.body) out.push({ seq: e.seq, text: l });
  }
  return out;
}
