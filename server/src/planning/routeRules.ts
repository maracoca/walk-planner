/**
 * The rules every planner is judged by, in one place, so the exact planner and
 * the baselines (baselines.ts) are compared fairly:
 *  - each requested stop is a "slot"; a route is an ordered list of (slot, candidate);
 *  - a route is valid when places are distinct (also between items: one cafe cannot be both "coffee" and "lunch"), the requested order is kept,
 *    every place is open on arrival (when its hours are known), walking + minimum
 *    stays fit the budget, and every optional stop adds at most
 *    `optionalAllowanceMinutes` of walking (a share of the time left after the required stops), both to the
 *    stops next to it and to the whole walk compared with the best plan without optional stops (`optionalBaseWalk`);
 *  - routes are compared by: more required stops, then more optional stops,
 *    then less walking minus each stop's value (placeValue: rating, confirmed wish).
 */
import { PARAMS } from "../params.js";
import type { PlanCandidate, PlanInput, PlanResult, PlannedStop, SkipReason } from "./planner.js";

/** What a place is worth in walking minutes: its rating (minutesPerStar, see withRatingWeight), plus its own bonus (a confirmed wish). */
export function placeValue(c: PlanCandidate, minutesPerStar: number): number {
  return (c.rating ?? 0) * minutesPerStar + (c.bonusMinutes ?? 0);
}

export interface Slot {
  item: number;
  /** Which copy of the item (0..count-1); copies are filled in order. */
  copy: number;
  required: boolean;
  order: number | null;
}

export interface RouteStop {
  slot: number;
  cand: number;
}

export interface RouteCheck {
  valid: boolean;
  /** Walking minutes start → stops → end. */
  walk: number;
  /** Walking + minimum stays. */
  time: number;
  /** Lower is better, compared lexicographically. */
  score: number[];
  /** Items whose optional stop broke the detour limit (for skip reasons). */
  detourBroken: number[];
}

/** One slot per requested stop; required first so that cutting keeps them. */
export function buildSlots(input: PlanInput): { slots: Slot[]; truncated: boolean } {
  let slots: Slot[] = [];
  input.items.forEach((it, i) => {
    for (let c = 0; c < it.count; c++) slots.push({ item: i, copy: c, required: it.required, order: it.order });
  });
  slots.sort((a, b) => Number(b.required) - Number(a.required));
  const truncated = slots.length > PARAMS.maxSlots.value;
  if (truncated) slots = slots.slice(0, PARAMS.maxSlots.value);
  return { slots, truncated };
}

export function pointOf(input: PlanInput, slots: Slot[], s: RouteStop): number {
  return input.candidates[slots[s.slot].item][s.cand].point;
}

/** The real place of a candidate: candidates of different items can stand for the same one. */
export const placeOf = (c: PlanCandidate): number => c.place ?? c.point;

export function checkRoute(input: PlanInput, slots: Slot[], route: RouteStop[]): RouteCheck {
  const { items, candidates, minutes } = input;
  const budget = input.budgetMinutes ?? Infinity;
  const invalid = (walk = Infinity): RouteCheck => ({ valid: false, walk, time: Infinity, score: [Infinity], detourBroken: [] });

  const seenSlots = new Set<number>();
  const seenPlaces = new Set<number>();
  let maxOrder = -Infinity;
  const cost = input.costMinutes ?? minutes;
  let time = 0;
  let walk = 0;
  let felt = 0;
  let here = 0;
  for (const s of route) {
    const slot = slots[s.slot];
    if (seenSlots.has(s.slot)) return invalid();
    seenSlots.add(s.slot);
    const p = pointOf(input, slots, s);
    const place = placeOf(candidates[slot.item][s.cand]);
    if (seenPlaces.has(place)) return invalid();
    seenPlaces.add(place);
    if (slot.order != null) {
      if (slot.order < maxOrder) return invalid();
      maxOrder = slot.order;
    }
    const leg = minutes[here][p];
    if (!Number.isFinite(leg)) return invalid();
    const item = items[slot.item];
    const arrive = time + leg;
    const cand = candidates[slot.item][s.cand];
    if (cand.isOpen && !cand.isOpen(arrive, item.stay.min)) return invalid();
    time = arrive + item.stay.min;
    walk += leg;
    felt += cost[here][p];
    here = p;
  }
  const toEnd = minutes[here][1];
  if (!Number.isFinite(toEnd)) return invalid();
  time += toEnd;
  walk += toEnd;
  felt += cost[here][1];
  if (time > budget + 1e-9) return invalid(walk);

  const pts = [0, ...route.map((s) => pointOf(input, slots, s)), 1];
  const detourBroken: number[] = [];
  route.forEach((s, k) => {
    if (slots[s.slot].required) return;
    const added = minutes[pts[k]][pts[k + 1]] + minutes[pts[k + 1]][pts[k + 2]] - minutes[pts[k]][pts[k + 2]];
    if (added > (input.optionalAllowanceMinutes ?? 0) + 1e-9) detourBroken.push(slots[s.slot].item);
  });
  if (detourBroken.length) return { ...invalid(walk), detourBroken };
  const optional = route.filter((s) => !slots[s.slot].required);
  if (optional.length && input.optionalBaseWalk != null && walk > input.optionalBaseWalk + optional.length * (input.optionalAllowanceMinutes ?? 0) + 1e-9) {
    return { ...invalid(walk), detourBroken: [...new Set(optional.map((s) => slots[s.slot].item))] };
  }

  const req = route.filter((s) => slots[s.slot].required).length;
  const value = route.reduce((sum, s) => sum + placeValue(candidates[slots[s.slot].item][s.cand], input.minutesPerStar ?? 0), 0);
  // Judged by the walk as it "feels" with street preferences when given, else by real walking minutes.
  const score = [-req, -(route.length - req), felt - value];
  return { valid: true, walk, time, score, detourBroken: [] };
}

export function lexLess(a: number[], b: number[]): boolean {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0, y = b[i] ?? 0;
    if (Math.abs(x - y) > 1e-9) return x < y;
  }
  return false;
}

/** Turn a chosen route into a plan: give spare minutes back to stays, and explain what is missing. */
export function finishPlan(
  input: PlanInput,
  slots: Slot[],
  route: RouteStop[],
  extra: { approximate: boolean; truncated: boolean; optionalRejectedByDetour: Set<number> },
): PlanResult {
  const { items, candidates, minutes } = input;
  const budget = input.budgetMinutes ?? Infinity;
  const check = checkRoute(input, slots, route);
  const walk = route.length ? check.walk : minutes[0][1];

  const stops: PlannedStop[] = route.map((s) => ({
    itemIndex: slots[s.slot].item,
    candidateIndex: s.cand,
    point: pointOf(input, slots, s),
    stayMinutes: items[slots[s.slot].item].stay.min,
  }));
  let spare = budget - walk - stops.reduce((sum, x) => sum + x.stayMinutes, 0);
  // A longer stay also moves every later arrival, so after each step every stop must still be open for its whole
  // stay (the stops were chosen with the shortest stays; E36 found a church visited past its closing time).
  const allOpen = () => {
    let clock = 0, prev = 0;
    for (const x of stops) {
      clock += minutes[prev][x.point];
      const c = candidates[x.itemIndex][x.candidateIndex];
      if (c.isOpen && !c.isOpen(clock, x.stayMinutes)) return false;
      clock += x.stayMinutes;
      prev = x.point;
    }
    return true;
  };
  const full = new Set<PlannedStop>();
  const growable = () => stops.filter((x) => !full.has(x) && x.stayMinutes < items[x.itemIndex].stay.preferred);
  while (spare > 1e-9 && growable().length) {
    // One minute at a time, in turns, so the spare time is shared fairly.
    for (const x of growable()) {
      const add = Math.min(1, spare, items[x.itemIndex].stay.preferred - x.stayMinutes);
      x.stayMinutes += add;
      if (allOpen()) spare -= add;
      else {
        x.stayMinutes -= add;
        full.add(x);
      }
      if (spare <= 1e-9) break;
    }
  }
  for (const x of stops) x.stayMinutes = Math.floor(x.stayMinutes + 1e-9);
  const staysShortened = stops.some((x) => x.stayMinutes < items[x.itemIndex].stay.preferred);
  const stayMinutes = stops.reduce((sum, x) => sum + x.stayMinutes, 0);

  const missing: PlanResult["missing"] = [];
  const placeAt = (x: PlannedStop) => placeOf(candidates[x.itemIndex][x.candidateIndex]);
  items.forEach((it, i) => {
    const got = stops.filter((x) => x.itemIndex === i).length;
    if (got >= it.count) return;
    const usedByOthers = new Set(stops.filter((x) => x.itemIndex !== i).map(placeAt));
    let reason: SkipReason;
    if (candidates[i].length === 0) reason = "no_candidates";
    else if (candidates[i].every((c) => usedByOthers.has(placeOf(c)))) reason = "already_used";
    else if (candidates[i].every((c) => c.isOpen && !c.isOpen(minutes[0][c.point], it.stay.min))) reason = "closed";
    else if (!it.required && extra.optionalRejectedByDetour.has(i)) reason = "optional_too_far";
    else reason = "over_budget";
    missing.push({ itemIndex: i, missing: it.count - got, reason });
  });

  return {
    stops,
    walkMinutes: walk,
    stayMinutes,
    totalMinutes: walk + stayMinutes,
    staysShortened,
    missing,
    approximate: extra.approximate,
    truncated: extra.truncated,
    optionalBaseWalk: input.optionalBaseWalk ?? null,
    optionalAllowanceMinutes: input.optionalAllowanceMinutes ?? null,
    minutesPerStar: input.minutesPerStar ?? 0,
  };
}
