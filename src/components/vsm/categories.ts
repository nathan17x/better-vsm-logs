import {
  ArrowRightLeft,
  Cable,
  CheckCheck,
  Circle,
  CircleHelp,
  Flame,
  Info,
  Layers,
  Layers2,
  Monitor,
  MousePointerClick,
  Network,
  OctagonAlert,
  PanelsTopLeft,
  Router,
  ServerCog,
  TriangleAlert,
  Unplug,
  Zap,
  type LucideIcon,
} from "lucide-react";
import type { Category } from "@/lib/vsm/types";

export interface CategoryMeta {
  label: string;
  icon: LucideIcon;
  /** Left accent bar + icon colour. */
  accent: string;
  text: string;
  badge: string;
  defaultOn: boolean;
}

export const CATEGORIES: Record<Category, CategoryMeta> = {
  route: {
    label: "Routes",
    icon: ArrowRightLeft,
    accent: "bg-sky-500",
    text: "text-sky-400",
    badge: "bg-sky-500/15 text-sky-300 ring-sky-500/30",
    defaultOn: true,
  },
  gpiRoute: {
    label: "GPI routes",
    icon: Cable,
    accent: "bg-teal-400",
    text: "text-teal-300",
    badge: "bg-teal-500/15 text-teal-200 ring-teal-500/30",
    defaultOn: true,
  },
  probel: {
    label: "ProBel routes",
    icon: Router,
    accent: "bg-lime-400",
    text: "text-lime-300",
    badge: "bg-lime-500/15 text-lime-200 ring-lime-500/30",
    defaultOn: true,
  },
  storageGroup: {
    label: "Storage groups",
    icon: Layers,
    accent: "bg-violet-500",
    text: "text-violet-400",
    badge: "bg-violet-500/15 text-violet-300 ring-violet-500/30",
    defaultOn: true,
  },
  panel: {
    label: "Panel",
    icon: MousePointerClick,
    accent: "bg-indigo-400",
    text: "text-indigo-300",
    badge: "bg-indigo-500/15 text-indigo-300 ring-indigo-500/30",
    defaultOn: true,
  },
  pageJump: {
    label: "Page jumps",
    icon: PanelsTopLeft,
    accent: "bg-pink-400",
    text: "text-pink-300",
    badge: "bg-pink-500/15 text-pink-200 ring-pink-500/30",
    defaultOn: true,
  },
  tally: {
    label: "Tally",
    icon: Circle,
    accent: "bg-red-500",
    text: "text-red-400",
    badge: "bg-red-500/15 text-red-300 ring-red-500/30",
    defaultOn: true,
  },
  gpi: {
    label: "GPI / GPO",
    icon: Zap,
    accent: "bg-amber-400",
    text: "text-amber-300",
    badge: "bg-amber-500/15 text-amber-200 ring-amber-500/30",
    defaultOn: true,
  },
  format: {
    label: "Format",
    icon: Monitor,
    accent: "bg-cyan-500",
    text: "text-cyan-400",
    badge: "bg-cyan-500/15 text-cyan-300 ring-cyan-500/30",
    defaultOn: true,
  },
  error: {
    label: "Errors",
    icon: OctagonAlert,
    accent: "bg-rose-600",
    text: "text-rose-400",
    badge: "bg-rose-600/20 text-rose-300 ring-rose-500/40",
    defaultOn: true,
  },
  warning: {
    label: "Warnings",
    icon: TriangleAlert,
    accent: "bg-yellow-500",
    text: "text-yellow-400",
    badge: "bg-yellow-500/15 text-yellow-200 ring-yellow-500/30",
    defaultOn: true,
  },
  connection: {
    label: "Connections",
    icon: Unplug,
    accent: "bg-orange-500",
    text: "text-orange-400",
    badge: "bg-orange-500/15 text-orange-300 ring-orange-500/30",
    defaultOn: true,
  },
  device: {
    label: "Device writes",
    icon: CheckCheck,
    accent: "bg-emerald-600",
    text: "text-emerald-400",
    badge: "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30",
    defaultOn: false,
  },
  peerSync: {
    label: "Peer sync",
    icon: ServerCog,
    accent: "bg-zinc-500",
    text: "text-zinc-400",
    badge: "bg-zinc-500/15 text-zinc-300 ring-zinc-500/30",
    defaultOn: false,
  },
  network: {
    label: "Network layer",
    icon: Network,
    accent: "bg-stone-500",
    text: "text-stone-400",
    badge: "bg-stone-500/15 text-stone-300 ring-stone-500/30",
    defaultOn: false,
  },
  vlayer: {
    label: "vLayer",
    icon: Layers2,
    accent: "bg-slate-500",
    text: "text-slate-400",
    badge: "bg-slate-500/15 text-slate-300 ring-slate-500/30",
    defaultOn: false,
  },
  ember: {
    label: "Ember+",
    icon: Flame,
    accent: "bg-neutral-500",
    text: "text-neutral-400",
    badge: "bg-neutral-500/15 text-neutral-300 ring-neutral-500/30",
    defaultOn: false,
  },
  unclassified: {
    label: "Unclassified",
    icon: CircleHelp,
    accent: "bg-zinc-700",
    text: "text-zinc-500",
    badge: "bg-zinc-500/15 text-zinc-400 ring-zinc-500/30",
    defaultOn: false,
  },
  system: {
    label: "System",
    icon: Info,
    accent: "bg-zinc-400",
    text: "text-zinc-300",
    badge: "bg-zinc-500/15 text-zinc-200 ring-zinc-500/30",
    defaultOn: true,
  },
};

export const CATEGORY_ORDER = Object.keys(CATEGORIES) as Category[];

/** Log timestamps are VSM wall-clock encoded as UTC. */
export function logTime(ts: number, ms = true) {
  const iso = new Date(ts).toISOString();
  return ms ? iso.slice(11, 23) : iso.slice(11, 19);
}

export function duration(ms: number) {
  if (ms < 1) return "<1 ms";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}
