/**
 * The street slider: for a plan's stops, the really different routes between "fastest" and "most of what the user wants
 * from the streets". The stops, their order and their stays do not change, so nothing is searched and nothing costs money.
 *
 * Several preference strengths are tried. A route gets a place on the slider only when it goes a different way than the
 * others (the two sidewalks of one road are the same way) and is clearly better than every faster one.
 */
import type { CityData, StreetGraph } from "../data/cityTypes.js";
import { METERS_PER_DEGREE } from "../data/geo.js";
import { chooseQuestions, streetQuestions } from "../osm/streetQuestions.js";
import { PARAMS } from "../params.js";
import { recentHours } from "../places/candidates.js";
import { openFor } from "../places/google.js";
import { costModel, coverage, hasSoftPreference, pathPoints, pathTo, relaxUntilConnected, shortestTree, type LatLng, type Path } from "../routing/router.js";
import { streetProperty } from "../routing/streetProperties.js";
import type { StreetPreference } from "../types.js";
import { legBetween, minutesFor, snap, UserError, type Leg, type Snapped } from "./planWalk.js";

export interface StreetRoutesRequest {
  /** The start, the plan's stops in order, and the end. */
  points: Array<{ lat: number; lng: number; stayMinutes: number; placeId: string | null }>;
  street: StreetPreference[];
  budgetMinutes: number | null;
  departAt?: string;
  /** The strength of the route on screen, which then always gets a place; left out after the user changed the wishes. */
  strength?: number;
  /** The start is somewhere on the way (after a new route during the walk). */
  onTheWay: boolean;
}

interface Candidate {
  strength: number;
  paths: Path[];
  meters: number;
  /** Percent of the walk on wanted streets, averaged over the wishes. */
  score: number;
}

/** Points every few metres along a path, for comparing two routes. */
function samples(graph: StreetGraph, path: Path, step = 15): LatLng[] {
  const pts = pathPoints(graph, path);
  const out: LatLng[] = [];
  path.edges.forEach((e, i) => {
    const n = Math.max(1, Math.ceil(graph.edgeLength[e] / step));
    const [a, b] = [pts[i], pts[i + 1]];
    for (let k = 0; k < n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  });
  return out.length ? out : pts;
}

/** The share of route a that is farther than params.sliderSameWayMeters from route b (compared leg by leg). */
export function shareElsewhere(graph: StreetGraph, a: Path[], b: Path[]): number {
  const max = PARAMS.sliderSameWayMeters.value;
  let far = 0, all = 0;
  a.forEach((path, k) => {
    const other = samples(graph, b[k]);
    for (const p of samples(graph, path)) {
      const kx = METERS_PER_DEGREE * Math.cos((p[0] * Math.PI) / 180);
      all++;
      if (!other.some((q) => Math.hypot((q[1] - p[1]) * kx, (q[0] - p[0]) * METERS_PER_DEGREE) <= max)) far++;
    }
  });
  return all ? far / all : 0;
}

export function sameWay(graph: StreetGraph, a: Path[], b: Path[]): boolean {
  return Math.max(shareElsewhere(graph, a, b), shareElsewhere(graph, b, a)) < PARAMS.sliderDifferentShare.value;
}

export function streetRoutes(city: CityData, req: StreetRoutesRequest) {
  const graph = city.graph;
  const startMs = req.departAt ? Date.parse(req.departAt) : Date.now();
  if (!Number.isFinite(startMs)) throw new UserError("departAt is not a valid date.");
  const snaps: Snapped[] = req.points.map((p) => {
    const s = snap(city, p);
    if (!s) throw new UserError("A point of the walk is outside this city's walking map.");
    return s;
  });

  // Stairs are there or not; a little less of them is not worth a place on the slider. So this wish is always a must here.
  let street = req.street.map((p) => (p.property === "no_steps" ? { ...p, mode: "require" as const } : p));
  const relaxed = new Set<StreetPreference["property"]>();
  for (let k = 0; k + 1 < snaps.length; k++) {
    const r = relaxUntilConnected(graph, street, snaps[k].node, snaps[k + 1].node);
    street = r.prefs;
    r.relaxed.forEach((x) => relaxed.add(x));
  }

  /** The route at one strength; null when a leg has none. */
  const route = (prefs: StreetPreference[], strength: number): Omit<Candidate, "score"> | null => {
    const model = costModel(graph, prefs, strength);
    const paths: Path[] = [];
    for (let k = 0; k + 1 < snaps.length; k++) {
      const path = pathTo(shortestTree(graph, model, snaps[k].node, [snaps[k + 1].node]), snaps[k + 1].node);
      if (!path) return null;
      paths.push(path);
    }
    return { strength, paths, meters: paths.reduce((sum, p) => sum + p.meters, 0) };
  };
  const scored = (c: Omit<Candidate, "score">): Candidate => {
    // Stairs are such a small part of a walk that they would only blur the other wishes.
    const cov = coverage(graph, street, c.paths).filter((x) => x.property !== "no_steps");
    return { ...c, score: cov.length ? cov.reduce((sum, x) => sum + x.goodPercent, 0) / cov.length : 0 };
  };

  const stays = req.points.reduce((sum, p) => sum + p.stayMinutes, 0);
  const legsOf = (c: Omit<Candidate, "score">): Leg[] =>
    c.paths.map((path, k) => legBetween(graph, path, req.points[k], req.points[k + 1], snaps[k], snaps[k + 1], k === 0 && req.onTheWay));
  const arrivals = (legs: Leg[]): number[] => {
    let clock = 0;
    return req.points.slice(1, -1).map((p, k) => {
      clock += minutesFor(legs[k].meters);
      const at = clock;
      clock += p.stayMinutes;
      return at;
    });
  };
  const openAll = (legs: Leg[]): boolean[] =>
    arrivals(legs).map((at, k) => {
      const p = req.points[k + 1];
      const hours = p.placeId ? recentHours(p.placeId) : null;
      return !hours || openFor(hours, startMs, at, p.stayMinutes);
    });

  const found = route(street, 1);
  if (!found) throw new UserError("There is no walking connection between these stops.");
  const shortest = scored(found);
  const walk = (legs: Leg[]) => legs.reduce((sum, l) => sum + minutesFor(l.meters), 0);
  const openFirst = openAll(legsOf(shortest));
  let noTime = false;
  /** Fits the time, and does not reach a stop after it closed when the fastest route does not. */
  const fits = (c: Candidate): boolean => {
    if (c.meters > shortest.meters * (1 + PARAMS.sliderMaxExtraPercent.value / 100)) return false;
    const legs = legsOf(c);
    const inTime = (req.budgetMinutes == null || walk(legs) + stays <= req.budgetMinutes) && openAll(legs).every((open, k) => open || !openFirst[k]);
    if (!inTime) noTime = true;
    return inTime;
  };

  // The route on screen, made with the wishes exactly as they were.
  const current = req.strength == null ? null : route(relaxed.size ? street : req.street, req.strength);
  const now = current && scored(current);
  const candidates: Candidate[] = [];
  const seen = new Set([shortest.paths.map((p) => p.edges.join()).join("|")]);
  if (hasSoftPreference(street)) {
    const steps = PARAMS.sliderSteps.value;
    for (let i = 1; i <= steps; i++) {
      const c = route(street, PARAMS.sliderStrongest.value ** (i / steps));
      if (!c) continue;
      const key = c.paths.map((p) => p.edges.join()).join("|");
      if (seen.has(key)) continue;
      seen.add(key);
      const s = scored(c);
      if (fits(s)) candidates.push(s);
    }
  }

  const gain = PARAMS.sliderMinGainPoints.value;
  const same = (a: Candidate, b: Candidate) => sameWay(graph, a.paths, b.paths);
  // First place: the fastest way, on the better side of the street when that costs next to nothing.
  const nearShortest = shortest.meters * (1 + PARAMS.sliderSameWayExtraPercent.value / 100);
  let first = shortest;
  for (const c of candidates) if (c.score > first.score && c.meters <= nearShortest && same(c, shortest)) first = c;
  if (now && same(now, shortest)) first = now;
  const chosen = [first];
  if (now && first !== now) chosen.push(now);

  const byScore = [...candidates].sort((a, b) => b.score - a.score || a.meters - b.meters);
  /** Different from every chosen route, and longer only where it is better. */
  const adds = (c: Candidate) =>
    chosen.every((x) => (c.meters > x.meters ? c.score - x.score >= gain : x.score - c.score >= gain) && !same(c, x));
  const best = byScore.find(adds);
  if (best) chosen.push(best);
  for (const c of [...candidates].sort((a, b) => a.meters - b.meters)) {
    if (chosen.length >= PARAMS.sliderMaxRoutes.value) break;
    if (adds(c)) chosen.push(c);
  }
  chosen.sort((a, b) => (a === first ? -1 : b === first ? 1 : a.meters - b.meters));

  // Without a route on screen: the best one within what the app may add on its own.
  const allowed = shortest.meters * (1 + PARAMS.preferenceMaxExtraPercent.value / 100);
  const at = now ? chosen.indexOf(now) : chosen.reduce((k, c, i) => (c.meters <= allowed ? i : k), 0);

  const names = [...relaxed].map((id) => `"${streetProperty(id)!.label}"`).join(" and ");
  return {
    /** The wishes the routes were made with; the app keeps them for a new route during the walk. */
    street,
    at,
    /** Some route was left out because of the time (the user's own, or a stop that closes). */
    noTime,
    notice: names ? `No walk here keeps to ${names} all the way; the route keeps to it where it can.` : null,
    routes: chosen.map((c) => {
      const legs = legsOf(c);
      const walkMinutes = Math.round(walk(legs));
      return {
        strength: c.strength,
        meters: legs.reduce((sum, l) => sum + l.meters, 0),
        legs,
        walkMinutes,
        totalMinutes: walkMinutes + stays,
        arriveMinutes: arrivals(legs).map(Math.round),
        coverage: coverage(graph, street, c.paths),
        questions: chooseQuestions(streetQuestions(graph, c.paths, city.streetChances)),
      };
    }),
  };
}
