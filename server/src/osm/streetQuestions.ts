/**
 * Which streets of a planned walk the app may ask the user about, and what each answer means in OSM.
 *
 * Three questions, each only where the map does not know the answer yet:
 *   lit       "Are there street lamps here?"        yes / no            -> lit=yes / lit=no
 *   surface   "Is this street paved?"               yes / no            -> surface=paved / surface=unpaved
 *   sidewalk  "Does this street have a sidewalk?"   both / one side / none -> sidewalk=both / (app only) / sidewalk=no
 *
 * A street qualifies when the walk follows it for a useful stretch (params.questionMinWayMeters). Sidewalks are
 * asked only on roads with traffic, and not when a sidewalk is already drawn as its own path next to the road
 * (then the right OSM value would be sidewalk=separate, which a walker cannot tell). "One side" is kept in the
 * app's own data only: OSM needs to know which side (left/right of the direction the way was drawn in), and a
 * walker cannot know that direction.
 *
 * The answers are uploaded to OpenStreetMap in the user's name (osmClient.ts).
 */
import type { StreetChanceLookup, StreetGraph } from "../data/cityTypes.js";
import { metersPerMinute, PARAMS } from "../params.js";
import type { LatLng, Path } from "../routing/router.js";
import { judgeStreet, streetProperty } from "../routing/streetProperties.js";

export type QuestionProperty = "lit" | "surface" | "sidewalk";
export type AnswerValue = "yes" | "no" | "both" | "one_side" | "none";

export const QUESTION_PROPERTIES: QuestionProperty[] = ["lit", "surface", "sidewalk"];

/** The answers each question accepts. */
export const ANSWERS: Record<QuestionProperty, AnswerValue[]> = {
  lit: ["yes", "no"],
  surface: ["yes", "no"],
  sidewalk: ["both", "one_side", "none"],
};

/** OSM keys that already answer the question; a way with any of them is not asked and never overwritten. */
export const ANSWER_KEYS: Record<QuestionProperty, string[]> = {
  lit: ["lit"],
  surface: ["surface"],
  sidewalk: ["sidewalk", "sidewalk:both", "sidewalk:left", "sidewalk:right"],
};

/**
 * The OSM tag an answer means. `upload: false` = kept in the app's own data only
 * (sidewalk=yes is understood by the app's sidewalk rule, but is not a precise OSM value).
 */
export function answerTag(property: QuestionProperty, value: AnswerValue): { key: string; value: string; upload: boolean } {
  switch (property) {
    case "lit":
      return { key: "lit", value: value === "yes" ? "yes" : "no", upload: true };
    case "surface":
      return { key: "surface", value: value === "yes" ? "paved" : "unpaved", upload: true };
    case "sidewalk":
      if (value === "both") return { key: "sidewalk", value: "both", upload: true };
      if (value === "none") return { key: "sidewalk", value: "no", upload: true };
      return { key: "sidewalk", value: "yes", upload: false };
  }
}

export function validAnswer(property: unknown, value: unknown): property is QuestionProperty {
  return QUESTION_PROPERTIES.includes(property as QuestionProperty) && ANSWERS[property as QuestionProperty].includes(value as AnswerValue);
}

export interface StreetQuestion {
  wayId: number;
  /** What the map does not know about this street; the app asks about one of them. */
  properties: QuestionProperty[];
  name: string | null;
  /** Metres of the walk on this street. */
  meters: number;
  /** How far along the walk the street starts. */
  atMeters: number;
  /** The walked parts of the street, as [lat, lng] lines (one per stretch). */
  segments: LatLng[][];
  /** The street model's chance of yes for each property (src/model/streetModel.ts), when it has one. */
  chances?: Partial<Record<QuestionProperty, number>>;
}

export interface QuestionRules {
  maxPerWalk: number;
  minGapSeconds: number;
  showSeconds: number;
  minWalkedMeters: number;
  nearWayMeters: number;
}

export function questionRules(): QuestionRules {
  return {
    maxPerWalk: PARAMS.questionMaxPerWalk.value,
    minGapSeconds: PARAMS.questionMinGapSeconds.value,
    showSeconds: PARAMS.questionShowSeconds.value,
    minWalkedMeters: PARAMS.questionMinWalkedMeters.value,
    nearWayMeters: PARAMS.questionNearWayMeters.value,
  };
}

/** Roads with traffic, where "is there a sidewalk?" makes sense (not footpaths, service roads or shared streets). */
const SIDEWALK_ROADS = new Set([
  "residential", "unclassified", "tertiary", "tertiary_link", "secondary", "secondary_link", "primary", "primary_link",
]);

/** The questions the map data leaves open for a street with these tags (before the separate-sidewalk check). */
export function unknownProperties(tags: Record<string, string>): QuestionProperty[] {
  const out: QuestionProperty[] = [];
  if (judgeStreet(streetProperty("lit")!, tags) === "unknown") out.push("lit");
  if (tags.surface === undefined && tags.highway !== "steps") out.push("surface");
  if (SIDEWALK_ROADS.has(tags.highway) && !ANSWER_KEYS.sidewalk.some((k) => tags[k] !== undefined)) out.push("sidewalk");
  return out;
}

// Sidewalks drawn as their own path

const CELL_DEG = 0.0005; // about 55 m north-south
const M_PER_DEG = 111_195;

interface SidewalkIndex {
  cells: Map<string, Array<[number, number, number, number]>>; // segments: lat1, lng1, lat2, lng2
}

const sidewalkIndexes = new WeakMap<StreetGraph, SidewalkIndex>();

function sidewalkIndex(graph: StreetGraph): SidewalkIndex {
  let idx = sidewalkIndexes.get(graph);
  if (idx) return idx;
  idx = { cells: new Map() };
  const pad = PARAMS.questionSeparateSidewalkMeters.value / M_PER_DEG;
  for (let n = 0; n < graph.nodeCount; n++) {
    for (let k = graph.adjStart[n]; k < graph.adjStart[n + 1]; k++) {
      const to = graph.adjTo[k];
      if (to < n) continue; // each edge once
      const tags = graph.tagSets[graph.edgeTagSet[graph.adjEdge[k]]];
      if (tags.footway !== "sidewalk") continue;
      const seg: [number, number, number, number] = [graph.lat[n], graph.lng[n], graph.lat[to], graph.lng[to]];
      const lat0 = Math.floor((Math.min(seg[0], seg[2]) - pad) / CELL_DEG), lat1 = Math.floor((Math.max(seg[0], seg[2]) + pad) / CELL_DEG);
      const lng0 = Math.floor((Math.min(seg[1], seg[3]) - pad * 2) / CELL_DEG), lng1 = Math.floor((Math.max(seg[1], seg[3]) + pad * 2) / CELL_DEG);
      for (let a = lat0; a <= lat1; a++) {
        for (let b = lng0; b <= lng1; b++) {
          const key = `${a},${b}`;
          const list = idx.cells.get(key);
          if (list) list.push(seg);
          else idx.cells.set(key, [seg]);
        }
      }
    }
  }
  sidewalkIndexes.set(graph, idx);
  return idx;
}

/** Metres from point p to segment s (flat approximation, fine at street scale). */
function pointSegmentMeters(p: LatLng, s: [number, number, number, number]): number {
  const kx = M_PER_DEG * Math.cos((p[0] * Math.PI) / 180);
  const ax = (s[1] - p[1]) * kx, ay = (s[0] - p[0]) * M_PER_DEG;
  const bx = (s[3] - p[1]) * kx, by = (s[2] - p[0]) * M_PER_DEG;
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
  return Math.hypot(ax + t * dx, ay + t * dy);
}

/** |cos| of the angle between two segments; 1 = parallel. */
function parallelness(a: [number, number, number, number], b: [number, number, number, number]): number {
  const k = Math.cos((a[0] * Math.PI) / 180);
  const ax = (a[3] - a[1]) * k, ay = a[2] - a[0];
  const bx = (b[3] - b[1]) * k, by = b[2] - b[0];
  const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
  return la === 0 || lb === 0 ? 0 : Math.abs(ax * bx + ay * by) / (la * lb);
}

const MIN_PARALLEL = Math.cos((30 * Math.PI) / 180);

/**
 * True when a sidewalk drawn as its own path runs alongside the walked street: within
 * params.questionSeparateSidewalkMeters of the middle of a walked stretch and roughly parallel to it
 * (so the sidewalks of a crossing street do not count).
 */
export function hasSeparateSidewalk(graph: StreetGraph, segments: LatLng[][]): boolean {
  const idx = sidewalkIndex(graph);
  const max = PARAMS.questionSeparateSidewalkMeters.value;
  for (const line of segments) {
    for (let i = 0; i + 1 < line.length; i++) {
      const road: [number, number, number, number] = [line[i][0], line[i][1], line[i + 1][0], line[i + 1][1]];
      const mid: LatLng = [(road[0] + road[2]) / 2, (road[1] + road[3]) / 2];
      const list = idx.cells.get(`${Math.floor(mid[0] / CELL_DEG)},${Math.floor(mid[1] / CELL_DEG)}`);
      if (list?.some((s) => pointSegmentMeters(mid, s) <= max && parallelness(road, s) >= MIN_PARALLEL)) return true;
    }
  }
  return false;
}

/**
 * Streets on the walk with something unknown. With the street model's chances: the streets it is least sure about
 * first (an answer there teaches it the most, E61), and on each street the least sure property first. Streets
 * without a chance, and all streets without a model, follow longest stretch first. Empty when the city has no way ids.
 */
export function streetQuestions(graph: StreetGraph, paths: Path[], chances?: StreetChanceLookup): StreetQuestion[] {
  const wayIds = graph.edgeWayId;
  if (!wayIds) return [];
  const byWay = new Map<number, StreetQuestion>();
  let walked = 0;
  for (const path of paths) {
    let current: { wayId: number; points: LatLng[] } | null = null;
    path.edges.forEach((e, i) => {
      const wayId = wayIds[e];
      const tags = graph.tagSets[graph.edgeTagSet[e]];
      const open = unknownProperties(tags);
      const at = walked;
      walked += graph.edgeLength[e];
      if (open.length === 0) {
        current = null;
        return;
      }
      const a = path.nodes[i], b = path.nodes[i + 1];
      let q = byWay.get(wayId);
      if (!q) {
        q = { wayId, properties: open, name: tags.name ?? null, meters: 0, atMeters: Math.round(at), segments: [] };
        byWay.set(wayId, q);
      }
      q.meters += graph.edgeLength[e];
      if (!current || current.wayId !== wayId) {
        current = { wayId, points: [[graph.lat[a], graph.lng[a]]] };
        q.segments.push(current.points);
      }
      current.points.push([graph.lat[b], graph.lng[b]]);
    });
  }
  const out: StreetQuestion[] = [];
  for (const q of byWay.values()) {
    if (q.meters < PARAMS.questionMinWayMeters.value) continue;
    if (q.properties.includes("sidewalk") && hasSeparateSidewalk(graph, q.segments)) {
      q.properties = q.properties.filter((p) => p !== "sidewalk");
    }
    if (q.properties.length > 0) out.push(chances ? withChances(q, chances) : q);
  }
  return out
    .sort((x, y) => (unsureness(y) ?? -1) - (unsureness(x) ?? -1) || y.meters - x.meters)
    .map((q) => ({ ...q, meters: Math.round(q.meters) }));
}

/**
 * The streets to really ask about, at most params.questionMaxPerWalk, from streetQuestions' list (least sure first).
 * The phone asks when the user reaches a street, and only a few times with a pause in between. Given the whole list it
 * asked about the first streets on the way: on the first real walk (E64) two of three questions went to parts of one
 * street the model was 99 % sure of, and none was left for the footpath it was least sure of. So the choice is made
 * here: least sure first, each street name once, and far enough apart that the pause never hides a chosen one.
 */
export function chooseQuestions(list: StreetQuestion[]): StreetQuestion[] {
  const apart = (PARAMS.questionMinGapSeconds.value / 60) * metersPerMinute() * PARAMS.questionGapMargin.value;
  const chosen: StreetQuestion[] = [];
  for (const q of list) {
    if (chosen.length >= PARAMS.questionMaxPerWalk.value) break;
    if (chosen.some((c) => (q.name !== null && c.name === q.name) || Math.abs(c.atMeters - q.atMeters) < apart)) continue;
    chosen.push(q);
  }
  return chosen;
}

/** The street model's question for each street question. */
const MODEL_QUESTION = { lit: "lit", surface: "paved", sidewalk: "sidewalk" } as const;

/** How unsure a chance is: 1 at 50 %, 0 at 0 % or 100 %. */
export function unsure(p: number): number {
  return 1 - Math.abs(2 * p - 1);
}

/** Adds the model's chances and puts the properties in order, least sure first (those without a chance last). */
function withChances(q: StreetQuestion, lookup: StreetChanceLookup): StreetQuestion {
  const chances: Partial<Record<QuestionProperty, number>> = {};
  for (const p of q.properties) {
    const c = lookup.chance(q.wayId, MODEL_QUESTION[p]);
    if (c !== null) chances[p] = Math.round(c * 1000) / 1000;
  }
  if (Object.keys(chances).length === 0) return q;
  const u = (p: QuestionProperty) => (chances[p] === undefined ? -1 : unsure(chances[p]!));
  return { ...q, properties: [...q.properties].sort((a, b) => u(b) - u(a)), chances };
}

/** The street's least sure chance, or null when the model has none for it. */
function unsureness(q: StreetQuestion): number | null {
  const values = Object.values(q.chances ?? {});
  return values.length ? Math.max(...values.map(unsure)) : null;
}
