/**
 * One request from start to finish:
 * find start and end → find candidate places → walking minutes between all
 * points → choose stops (planner.ts) → route each leg with the street
 * preferences → coverage and explanations.
 */
import type { CityData } from "../data/cityTypes.js";
import { PARAMS, metersPerMinute } from "../params.js";
import { findCandidates, givenCandidates, isPlace, NO_CHOICES, samePlace, type Candidate, type Choices, type GivenPlace } from "../places/candidates.js";
import { findLocation, openFor } from "../places/google.js";
import {
  costModel,
  coverage,
  hasSoftPreference,
  haversineMeters,
  pathPoints,
  pathTo,
  relaxUntilConnected,
  shortestTree,
  strengths,
  walkLeg,
  type CostModel,
  type Coverage,
  type LatLng,
  type Path,
} from "../routing/router.js";
import type { Item, StreetPreference } from "../types.js";
import { plan, type PlanCandidate, type PlanInput, type PlanResult, type SkipReason } from "./planner.js";
import { minimumStay } from "./stays.js";
import { adjustedRating } from "../places/rating.js";
import { chooseQuestions, questionRules, streetQuestions } from "../osm/streetQuestions.js";
import { streetProperty } from "../routing/streetProperties.js";

export type LocationInput = { text: string } | { lat: number; lng: number; label?: string };

export interface PlanRequest {
  origin: LocationInput;
  destination: LocationInput;
  budgetMinutes: number | null;
  departAt?: string;
  items: Item[];
  street: StreetPreference[];
  /**
   * How closely to follow the "prefer" street wishes: a good street counts as this fraction of its length, 1 = not at all.
   * Set by the app after the user moved the street slider (streetRoutes.ts); otherwise the app's own rule applies.
   */
  streetStrength?: number;
  /** For a second plan: places to replace, and places the user picked (see Stop.alternatives in docs/api.md). */
  choices?: Choices;
  /** For a new route during a walk: the only places considered; nothing is searched. */
  places?: GivenPlace[];
}

export class UserError extends Error {}

export interface Place {
  name: string;
  lat: number;
  lng: number;
}

export interface Snapped {
  node: number;
  /** Straight walk from the point to its street node. */
  snapMeters: number;
}

export const minutesFor = (meters: number) => meters / metersPerMinute();

async function resolve(city: CityData, input: LocationInput, what: string): Promise<Place> {
  if ("text" in input) {
    const text = input.text?.trim();
    if (!text) throw new UserError(`The ${what} is empty.`);
    const found = await findLocation(text, city.config.bbox);
    if (!found) throw new UserError(`Could not find "${text}".`);
    return { name: found.name, lat: found.lat, lng: found.lng };
  }
  if (!Number.isFinite(input.lat) || !Number.isFinite(input.lng)) throw new UserError(`The ${what} has no valid coordinates.`);
  return { name: input.label ?? "Selected point", lat: input.lat, lng: input.lng };
}

export function snap(city: CityData, p: { lat: number; lng: number }): Snapped | null {
  const node = city.graph.nearestNode(p.lat, p.lng, PARAMS.snapMaxMeters.value);
  if (node < 0) return null;
  return { node, snapMeters: haversineMeters(p, { lat: city.graph.lat[node], lng: city.graph.lng[node] }) };
}

function skipMessage(reason: SkipReason | "unreachable" | "no_match", label: string, wish: string, allowance: number | null): string {
  const l = label.toLowerCase();
  switch (reason) {
    case "no_match":
      return `No ${l} found near your route that is ${wish}.`;
    case "no_candidates":
      return `No ${l} found near your route.`;
    case "unreachable":
      return `The ${l} places found cannot be reached on foot using the street map.`;
    case "already_used":
      return `The only ${l} found is already a stop for something else.`;
    case "over_budget":
      return `A ${l} does not fit in your time.`;
    case "optional_too_far":
      return `Skipped the ${l}: every option adds more than ${Math.round(allowance ?? 0)} minutes of walking, more than an optional stop may take of the time left.`;
    case "closed":
      return `Every ${l} found is closed when you would get there.`;
  }
}

/**
 * Everything before choosing stops: find start and end, candidate places (OSM + Google, merged and shortlisted),
 * opening hours, and walking minutes between all points. Shared with the planner benchmark, so it plans on
 * exactly the problems the app builds.
 */
export interface PlanOptions {
  /**
   * How "prefer" street preferences are used:
   *  separate  stops are chosen on plain walking times (+ a reserve), preferences shape each leg afterwards;
   *  joint     the walking table is built from preference-shaped routes, so stops are chosen by how the walk "feels"
   *            (good streets shorter, bad ones longer) while the budget uses the real minutes of those routes.
   */
  streetMode?: "separate" | "joint";
  /** Work out, for every stop, the other places that would fit in its stead (for the app; not needed by evaluations). */
  alternatives?: boolean;
}

/**
 * The app's default: joint. Measured in three cities (experiments E19, E20): more of the walk on good streets, about half
 * the bad ones, slightly more stops, 0.2-0.5 min more walking, same run time.
 */
export const DEFAULT_STREET_MODE: NonNullable<PlanOptions["streetMode"]> = "joint";

/**
 * The preference strength for the joint mode. Starts at params.jointPreferenceStrength and weakens step by step
 * (the same steps the separate mode tries) until the walk from start to end
 *  - is at most params.preferenceMaxExtraPercent longer than the shortest walk (the separate mode's rule), and
 *  - fits the time budget, because every plan walks at least that far.
 * Strength 1 (plain length) is the last resort, so a walk that fits without preferences always fits here too.
 * This only looks at the walk from start to end; preparePlan weakens it further when a required stop would be lost.
 */
function jointModel(graph: CityData["graph"], prefs: StreetPreference[], hard: CostModel, so: Snapped, sd: Snapped, budget: number | null, chosen?: number): { model: CostModel; strength: number } {
  const shortest = shortestTree(graph, hard, so.node, [sd.node]).meters[sd.node];
  // A strength the user chose on the slider may cost as much as the slider allows.
  const limit = shortest * (1 + (chosen == null ? PARAMS.preferenceMaxExtraPercent : PARAMS.sliderMaxExtraPercent).value / 100);
  const start = chosen ?? PARAMS.jointPreferenceStrength.value;
  if (start >= 1) return { model: hard, strength: 1 };
  for (const s of [start, ...strengths().filter((x) => x > start && x < 1)]) {
    const model = costModel(graph, prefs, s);
    const m = shortestTree(graph, model, so.node, [sd.node]).meters[sd.node];
    if (!Number.isFinite(m)) continue;
    const fitsBudget = budget == null || minutesFor(m + so.snapMeters + sd.snapMeters) <= budget;
    if (m <= limit && fitsBudget) return { model, strength: s };
  }
  return { model: hard, strength: 1 };
}

export async function preparePlan(city: CityData, req: PlanRequest, options: PlanOptions = {}) {
  const budget = req.budgetMinutes != null && req.budgetMinutes > 0 ? Math.min(req.budgetMinutes, PARAMS.maxBudgetMinutes.value) : null;
  const startMs = req.departAt ? Date.parse(req.departAt) : Date.now();
  if (!Number.isFinite(startMs)) throw new UserError("departAt is not a valid date.");

  const [origin, dest] = await Promise.all([resolve(city, req.origin, "start"), resolve(city, req.destination, "end")]);
  const so = snap(city, origin), sd = snap(city, dest);
  if (!so) throw new UserError(`"${origin.name}" is outside this city's walking map.`);
  if (!sd) throw new UserError(`"${dest.name}" is outside this city's walking map.`);

  // Required streets that leave no walk at all become preferences (the plan says so), instead of no plan.
  const { prefs: street, relaxed } = relaxUntilConnected(city.graph, req.street, so.node, sd.node);
  req = { ...req, street };

  const found = req.places
    ? givenCandidates(req.items, req.places, city.config.ratingMean ?? PARAMS.ratingPriorMean.value)
    : await findCandidates(city, req.items, origin, dest, budget, startMs, req.choices);
  const choices = req.choices ?? NO_CHOICES;

  // Points: 0 = start, 1 = end, then reachable candidates.
  const snaps: Snapped[] = [so, sd];
  const pointPlace: Array<Candidate | null> = [null, null];
  const unreachableItems = new Set<number>();
  /** One entry per real place, with its first point: a place found for two items has a point for each. */
  const places: Array<{ point: number; seen: Candidate[] }> = [];
  const planCands: PlanCandidate[][] = found.map((f, i) => {
    const list: PlanCandidate[] = [];
    // Picked places for every stop of this item: nothing else is considered.
    const picks = choices.choose.filter((x) => x.itemId === req.items[i].id);
    const picked = f.candidates.filter((c) => picks.some((x) => isPlace(c, x.placeId)));
    const onlyPicked = picked.length > 0 && picked.length >= req.items[i].count;
    for (const c of onlyPicked ? picked : f.candidates) {
      const wanted = picked.includes(c) ? 1 : choices.avoid.some((id) => isPlace(c, id)) ? -1 : 0;
      const s = snap(city, c);
      if (!s) continue;
      snaps.push(s);
      pointPlace.push(c);
      const point = snaps.length - 1;
      let place = places.find((p) => p.seen.some((x) => samePlace(x, c)));
      if (place) place.seen.push(c);
      else places.push((place = { point, seen: [c] }));
      list.push({
        point,
        place: place.point,
        rating: adjustedRating(c.rating, c.ratingCount, f.ratingMean),
        bonusMinutes: (c.wish === "yes" ? PARAMS.wishConfirmedBonusMinutes.value : 0) + wanted * PARAMS.avoidPenaltyMinutes.value,
        isOpen: c.hours ? (arrive, stay) => openFor(c.hours!, startMs, arrive, stay) : undefined,
      });
    }
    if (f.candidates.length > 0 && list.length === 0) unreachableItems.add(i);
    return list;
  });

  const graph = city.graph;
  const hard = costModel(graph, req.street, 1);
  const soft = hasSoftPreference(req.street);
  const joint = soft && (options.streetMode ?? DEFAULT_STREET_MODE) === "joint";
  // Joint: one preference strength for the whole request; legs later follow the same routes.
  const start = joint ? jointModel(graph, req.street, hard, so, sd, budget, req.streetStrength) : null;
  const reserve = soft && !joint ? 1 + PARAMS.preferenceMaxExtraPercent.value / 100 : 1;
  const nodes = snaps.map((s) => s.node);
  /** Walking minutes between all points on the routes of this model. */
  const tables = (model: CostModel): { minutes: number[][]; costMinutes?: number[][] } => {
    const minutes: number[][] = [];
    const costMinutes: number[][] = [];
    snaps.forEach((from, a) => {
      // Separate: real minutes of the shortest walk allowed by the hard requirements (+ reserve for preferences).
      // Joint: real minutes and "felt" minutes of the preference-shaped walk.
      const tree = shortestTree(graph, model, from.node, nodes);
      minutes.push(
        snaps.map((to, b) => {
          if (a === b) return 0;
          const m = tree.meters[to.node];
          return Number.isFinite(m) ? minutesFor(m * reserve + from.snapMeters + to.snapMeters) : Infinity;
        }),
      );
      if (joint) {
        costMinutes.push(
          snaps.map((to, b) => {
            if (a === b) return 0;
            const c = tree.cost[to.node];
            return Number.isFinite(c) ? minutesFor(c + from.snapMeters + to.snapMeters) : Infinity;
          }),
        );
      }
    });
    return joint ? { minutes, costMinutes } : { minutes };
  };

  const base = {
    items: req.items.map((it) => ({
      required: it.required,
      order: it.order,
      count: Math.max(1, Math.min(PARAMS.maxCountPerItem.value, Math.round(it.count))),
      stay: { preferred: it.stayMinutes, min: minimumStay(it.stayMinutes, it.stayFixed) },
    })),
    candidates: planCands,
    budgetMinutes: budget,
  };
  let prefModel = start?.model ?? null;
  let streetStrength = start?.strength ?? 1;
  let input: PlanInput = { ...base, ...tables(prefModel ?? hard) };
  if (!Number.isFinite(input.minutes[0][1])) throw new UserError("There is no walking connection between the start and the end with these street requirements.");

  // A wish about streets must not cost a stop the person asked for: when a required stop is lost, see whether plain
  // walking keeps it, and if so take the strongest preference that keeps as many.
  let preferenceEased = false;
  if (start && start.strength < 1) {
    const requiredStops = (r: PlanResult) => r.stops.filter((s) => base.items[s.itemIndex].required).length;
    const first = plan(input);
    if (first.missing.some((m) => base.items[m.itemIndex].required && planCands[m.itemIndex].length > 0)) {
      const plain: PlanInput = { ...base, ...tables(hard) };
      const target = requiredStops(plan(plain));
      if (target > requiredStops(first)) {
        preferenceEased = true;
        prefModel = hard;
        streetStrength = 1;
        input = plain;
        for (const s of strengths().filter((x) => x > start.strength && x < 1)) {
          const model = costModel(graph, req.street, s);
          const weaker: PlanInput = { ...base, ...tables(model) };
          if (requiredStops(plan(weaker)) < target) continue;
          prefModel = model;
          streetStrength = s;
          input = weaker;
          break;
        }
      }
    }
  }
  return { budget, startMs, origin, dest, so, sd, found, snaps, pointPlace, unreachableItems, hard, prefModel, input, street, streetStrength, relaxed, preferenceEased };
}

/**
 * For each stop, the other shortlisted places of its item that fit when every other stop keeps its place (the order may
 * change), with the walking they add. Uses the same rules as the plan itself, so a place offered here can be planned.
 */
function alternativesFor(input: PlanInput, result: PlanResult): Array<Array<{ point: number; extraMinutes: number }>> {
  const kept = result.stops.map((s) => input.candidates[s.itemIndex][s.candidateIndex]);
  const used = new Set(kept.map((c) => c.place ?? c.point));
  const items = input.items.map((it, i) => ({ ...it, count: result.stops.filter((s) => s.itemIndex === i).length }));
  return result.stops.map((stop, k) => {
    const out: Array<{ point: number; extraMinutes: number }> = [];
    for (const other of input.candidates[stop.itemIndex]) {
      if (used.has(other.place ?? other.point)) continue;
      const candidates = input.items.map((_, i) =>
        result.stops.flatMap((s, j) => (s.itemIndex === i ? [{ ...(j === k ? other : kept[j]), bonusMinutes: 0 }] : [])),
      );
      const r = plan({ ...input, items, candidates, minutesPerStar: result.minutesPerStar });
      if (r.stops.length === result.stops.length) out.push({ point: other.point, extraMinutes: Math.round(r.walkMinutes - result.walkMinutes) });
    }
    return out.sort((a, b) => a.extraMinutes - b.extraMinutes);
  });
}

/**
 * Routes run between the map's points (corners and bends), so a walk that starts in the middle of a straight street first
 * goes back to the nearest one. When the route then passes the start again, it is cut there. Used for new routes during
 * a walk, where "go back 40 m first" would be wrong; points = [start, nearest map point, next map point, ...].
 */
export function withoutWayBack(points: LatLng[], meters: number): { points: LatLng[]; meters: number } {
  if (points.length < 3) return { points, meters };
  const [p, a, b] = points;
  const kx = Math.cos((p[0] * Math.PI) / 180);
  const dx = (b[1] - a[1]) * kx, dy = b[0] - a[0];
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? ((p[1] - a[1]) * kx * dx + (p[0] - a[0]) * dy) / len2 : 0;
  if (t <= 0 || t >= 1) return { points, meters };
  const at: LatLng = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
  const far = (x: LatLng, y: LatLng) => haversineMeters({ lat: x[0], lng: x[1] }, { lat: y[0], lng: y[1] });
  const side = far(p, at);
  // Beside the street, not merely somewhere in its direction.
  if (side > PARAMS.questionNearWayMeters.value) return { points, meters };
  return { points: [p, at, ...points.slice(2)], meters: Math.max(0, meters - far(p, a) - far(a, at) + side) };
}

export interface Leg {
  points: LatLng[];
  meters: number;
  minutes: number;
}

/** A leg as the app draws it: from the place itself to the street, along the route, and to the next place. */
export function legBetween(graph: CityData["graph"], path: Path, from: { lat: number; lng: number }, to: { lat: number; lng: number }, a: Snapped, b: Snapped, onTheWay: boolean): Leg {
  const whole = { points: [[from.lat, from.lng], ...pathPoints(graph, path), [to.lat, to.lng]] as LatLng[], meters: path.meters + a.snapMeters + b.snapMeters };
  const { points, meters } = onTheWay ? withoutWayBack(whole.points, whole.meters) : whole;
  return { points, meters: Math.round(meters), minutes: Math.round(minutesFor(meters)) };
}

export async function planWalk(city: CityData, req: PlanRequest, options: PlanOptions = {}) {
  const { budget, startMs, origin, dest, so, sd, found, snaps, pointPlace, unreachableItems, hard, prefModel, input, street, streetStrength, relaxed, preferenceEased } = await preparePlan(city, req, options);
  req = { ...req, street };
  const graph = city.graph;
  const result = plan(input);

  // Route each leg with the street preferences.
  const seq = [0, ...result.stops.map((s) => s.point), 1];
  const paths: Path[] = [];
  const legs: Leg[] = [];
  for (let k = 0; k + 1 < seq.length; k++) {
    const a = snaps[seq[k]], b = snaps[seq[k + 1]];
    // Joint: follow the same preference-shaped routes the stops were chosen on. Separate: the 12 % rule per leg.
    const jointPath = prefModel ? pathTo(shortestTree(graph, prefModel, a.node, [b.node]), b.node) : null;
    const leg = prefModel ? (jointPath ? { path: jointPath } : null) : walkLeg(graph, req.street, a.node, b.node, hard);
    if (!leg) throw new Error("A planned leg has no route");
    paths.push(leg.path);
    const from = k === 0 ? origin : pointPlace[seq[k]]!;
    const to = k + 2 === seq.length ? dest : pointPlace[seq[k + 1]]!;
    legs.push(legBetween(graph, leg.path, from, to, a, b, k === 0 && !!req.places));
  }

  // The plan reserved extra walking for street preferences; give unused minutes back to shortened stays.
  const realWalk = legs.reduce((sum, l) => sum + minutesFor(l.meters), 0);
  if (budget != null) {
    let spare = budget - realWalk - result.stops.reduce((sum, s) => sum + s.stayMinutes, 0);
    // Every stop must stay open for its whole stay at the real arrival times (as in finishPlan).
    const allOpen = () => {
      let clock = 0;
      return result.stops.every((s, k) => {
        clock += minutesFor(legs[k].meters);
        const h = pointPlace[s.point]!.hours;
        const ok = !h || openFor(h, startMs, clock, s.stayMinutes);
        clock += s.stayMinutes;
        return ok;
      });
    };
    for (const s of result.stops) {
      let add = Math.max(0, Math.min(Math.floor(spare), req.items[s.itemIndex].stayMinutes - s.stayMinutes));
      while (add > 0) {
        s.stayMinutes += add;
        if (allOpen()) break;
        s.stayMinutes -= add;
        add--;
      }
      spare -= add;
    }
  }
  const staysShortened = result.stops.some((s) => s.stayMinutes < req.items[s.itemIndex].stayMinutes);

  const others = options.alternatives ? alternativesFor(input, result) : null;
  let clock = 0;
  const stops = result.stops.map((s, k) => {
    clock += minutesFor(legs[k].meters);
    const c = pointPlace[s.point]!;
    const item = req.items[s.itemIndex];
    const stop = {
      itemId: item.id,
      label: item.label,
      name: c.name,
      lat: c.lat,
      lng: c.lng,
      source: c.source,
      /** The item's wish when this place was confirmed to fit it ("modern"), otherwise null. */
      wishConfirmed: c.wish === "yes" ? item.details : null,
      rating: c.rating,
      ratingCount: c.ratingCount,
      address: c.address,
      stayMinutes: s.stayMinutes,
      arriveMinute: Math.round(clock),
      /**
       * Open for the whole stay at the final arrival time (after legs were routed and stays lengthened);
       * null when the opening hours are not known.
       */
      openWholeStay: c.hours ? openFor(c.hours, startMs, clock, s.stayMinutes) : null,
      /** Where the opening hours come from; null = unknown. */
      hoursSource: c.hoursSource,
      /** For a second plan (choices) or a new route (places). */
      placeId: c.id,
      ...(others && {
        /** Other places that fit here, nearest first. */
        alternatives: others[k].map(({ point, extraMinutes }) => {
          const o = pointPlace[point]!;
          return { placeId: o.id, name: o.name, source: o.source, rating: o.rating, ratingCount: o.ratingCount, address: o.address, extraMinutes };
        }),
      }),
    };
    clock += s.stayMinutes;
    return stop;
  });

  const walkMinutes = Math.round(legs.reduce((sum, l) => sum + minutesFor(l.meters), 0));
  const stayMinutes = stops.reduce((sum, s) => sum + s.stayMinutes, 0);
  const plainTree = shortestTree(graph, costModel(graph, [], 1), so.node, [sd.node]);
  const shortestWalkMinutes = Math.round(minutesFor(plainTree.meters[sd.node] + so.snapMeters + sd.snapMeters));

  const skipped = result.missing.map((m) => {
    const item = req.items[m.itemIndex];
    const f = found[m.itemIndex];
    // Places dropped before planning: say why, instead of "none found".
    const droppedReason = m.reason === "no_candidates" && f.candidates.length === 0
      ? f.dropped.closed > 0 ? "closed" : f.dropped.tooFar > 0 ? "over_budget" : null
      : null;
    const reason = unreachableItems.has(m.itemIndex)
      ? "unreachable"
      : f.wishStatus === "no_match"
        ? "no_match"
        : droppedReason ?? m.reason;
    return {
      itemId: item.id,
      label: item.label,
      reason,
      message: skipMessage(reason, item.label, item.details, result.optionalAllowanceMinutes) + (m.missing < item.count ? ` (${item.count - m.missing} of ${item.count} found)` : ""),
      cityCount: found[m.itemIndex].cityCount,
    };
  });

  const notices: string[] = [];
  if (relaxed.length > 0) {
    const names = relaxed.map((id) => `"${streetProperty(id)!.label}"`).join(" and ");
    const these = relaxed.length > 1 ? "these are wishes" : "this is a wish";
    notices.push(`No walk to the end keeps to ${names} all the way, so ${these} here, not a must: the route keeps to ${relaxed.length > 1 ? "them" : "it"} where it can.`);
  }
  const avoid = req.choices?.avoid ?? [];
  const again = result.stops.map((s) => pointPlace[s.point]!).filter((c) => avoid.some((id) => isPlace(c, id)) && !req.choices!.choose.some((x) => isPlace(c, x.placeId)));
  if (again.length > 0) notices.push(`Still in the plan, because no other place fits: ${again.map((c) => c.name).join(", ")}.`);
  if (preferenceEased) notices.push("Your street wishes are followed less closely on this walk: otherwise a stop you asked for would not fit in your time.");
  req.items.forEach((item, i) => {
    // The first plan already said how the places of a new route fit the wish.
    if (!item.details.trim() || req.places) return;
    const unconfirmed = result.stops.filter((s) => s.itemIndex === i && pointPlace[s.point]?.wish !== "yes");
    if (unconfirmed.length === 0) return;
    if (found[i].wishStatus === "unconfirmed") {
      notices.push(`Could not confirm "${item.details}" for any ${item.label.toLowerCase()} nearby; the stop may not match it.`);
    } else {
      // A confirmed place exists but was too far out of the way to be worth it.
      const names = unconfirmed.map((s) => pointPlace[s.point]!.name).join(", ");
      notices.push(`"${item.details}" could not be confirmed for ${names}; the ${item.label.toLowerCase()} places confirmed to match were farther out of the way.`);
    }
  });
  if (result.truncated) notices.push(`This request has more than ${PARAMS.maxSlots.value} stops; only the first ones were planned.`);

  const cov: Coverage[] = coverage(graph, req.street, paths);
  return {
    /** Send it back with choices, so the second plan is for the same moment. */
    departAt: new Date(startMs).toISOString(),
    origin,
    destination: dest,
    stops,
    legs,
    totals: {
      walkMinutes,
      stayMinutes,
      totalMinutes: walkMinutes + stayMinutes,
      budgetMinutes: budget,
      withinBudget: budget == null || walkMinutes + stayMinutes <= budget,
      staysShortened,
      shortestWalkMinutes,
    },
    coverage: cov,
    /** How closely the "prefer" street wishes were followed; sent back for the street slider and for a new route. */
    streetStrength,
    skipped,
    notices,
    /** Required street properties that were turned into wishes because no walk keeps to them (see relaxUntilConnected). */
    streetRelaxed: relaxed,
    /** What the optional stops add to the walk, in the planner's walking minutes (E40); null without optional stops. */
    optionalDetour:
      result.optionalBaseWalk == null
        ? null
        : {
            walkMinutes: result.walkMinutes,
            withoutOptionalMinutes: result.optionalBaseWalk,
            optionalStops: result.stops.filter((s) => !input.items[s.itemIndex].required).length,
            allowedPerStopMinutes: result.optionalAllowanceMinutes ?? 0,
          },
    /** Streets on this walk the app may ask about (unknown lighting, surface or sidewalks), and how to ask. */
    /** When the app should ask for a new route during the walk. */
    reroute: {
      offRouteMeters: PARAMS.offRouteMeters.value,
      offRouteSeconds: PARAMS.offRouteSeconds.value,
      offRouteWalkedMeters: PARAMS.offRouteWalkedMeters.value,
      gapSeconds: PARAMS.rerouteGapSeconds.value,
      reachedMeters: PARAMS.stopReachedMeters.value,
    },
    questions: { rules: questionRules(), streets: chooseQuestions(streetQuestions(graph, paths, city.streetChances)) },
  };
}
