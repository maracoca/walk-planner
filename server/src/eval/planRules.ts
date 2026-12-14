/**
 * Rules every plan must keep, whatever the sentence (docs/experiments.md, E36). They need no expected answer, so
 * they can be checked on many plans made from the same sentences in other places and at other times.
 *
 *   open      every stop with known opening hours is open for the whole stay, at the final arrival time
 *   time      walking + stays fit the time the person gave
 *   required  every required item has its stops, or the plan says why it is missing
 *   order     items given an order ("first … then …") are visited in that order
 *   streets   a required street property has no bad street on the route, unless the plan says it was loosened
 *   detour    the optional stops add at most their allowed minutes each to the best walk without them (E40)
 */

export type RuleId = "open" | "time" | "required" | "order" | "streets" | "detour";

export interface RuleItem {
  id: string;
  label: string;
  required: boolean;
  order: number | null;
  count: number;
}

export interface RulePlan {
  stops: Array<{ itemId: string; name: string | null; arriveMinute: number; stayMinutes: number; openWholeStay: boolean | null }>;
  totals: { walkMinutes: number; stayMinutes: number; budgetMinutes: number | null };
  coverage: Array<{ property: string; badPercent: number }>;
  skipped: Array<{ itemId: string; reason: string }>;
  streetRelaxed: string[];
  optionalDetour?: { walkMinutes: number; withoutOptionalMinutes: number; optionalStops: number; allowedPerStopMinutes: number } | null;
}

export interface Violation {
  rule: RuleId;
  detail: string;
}

export function checkPlan(items: RuleItem[], street: Array<{ property: string; mode: "prefer" | "require" }>, plan: RulePlan): Violation[] {
  const out: Violation[] = [];

  for (const s of plan.stops) {
    if (s.openWholeStay === false) out.push({ rule: "open", detail: `${s.name ?? s.itemId}: not open for the whole stay (arrive minute ${s.arriveMinute}, stay ${s.stayMinutes} min)` });
  }

  const t = plan.totals;
  if (t.budgetMinutes != null && t.walkMinutes + t.stayMinutes > t.budgetMinutes) {
    out.push({ rule: "time", detail: `${t.walkMinutes} walking + ${t.stayMinutes} stays > ${t.budgetMinutes} minutes` });
  }

  for (const it of items) {
    if (!it.required) continue;
    const placed = plan.stops.filter((s) => s.itemId === it.id).length;
    const explained = plan.skipped.some((s) => s.itemId === it.id);
    if (placed < it.count && !explained) out.push({ rule: "required", detail: `${it.label}: ${placed} of ${it.count} placed, no reason given` });
  }

  const orderOf = new Map(items.filter((it) => it.order != null).map((it) => [it.id, it.order!]));
  const visited = [...plan.stops].sort((a, b) => a.arriveMinute - b.arriveMinute).filter((s) => orderOf.has(s.itemId));
  for (let k = 1; k < visited.length; k++) {
    if (orderOf.get(visited[k].itemId)! < orderOf.get(visited[k - 1].itemId)!) {
      out.push({ rule: "order", detail: `${visited[k].name ?? visited[k].itemId} (order ${orderOf.get(visited[k].itemId)}) after ${visited[k - 1].name ?? visited[k - 1].itemId} (order ${orderOf.get(visited[k - 1].itemId)})` });
    }
  }

  for (const p of street) {
    if (p.mode !== "require" || plan.streetRelaxed.includes(p.property)) continue;
    const bad = plan.coverage.find((c) => c.property === p.property)?.badPercent ?? 0;
    if (bad > 0) out.push({ rule: "streets", detail: `${p.property} required, but ${bad}% of the route is bad for it` });
  }

  const d = plan.optionalDetour;
  if (d && d.optionalStops > 0) {
    const extra = d.walkMinutes - d.withoutOptionalMinutes;
    if (extra > d.optionalStops * d.allowedPerStopMinutes + 1e-6) {
      out.push({ rule: "detour", detail: `${d.optionalStops} optional stop(s) add ${extra.toFixed(1)} minutes, more than ${d.optionalStops} × ${d.allowedPerStopMinutes}` });
    }
  }
  return out;
}
