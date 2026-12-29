import type { EventSummary } from "./types";

/** Does the event match the search box? `q` is already trimmed and lower case. */
export function matchesQuery(e: EventSummary, q: string) {
  if (!q) return true;
  return (
    e.title.toLowerCase().includes(q) ||
    Boolean(e.subtitle?.toLowerCase().includes(q)) ||
    e.details.some((d) => d.toLowerCase().includes(q))
  );
}
