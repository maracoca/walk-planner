/**
 * Which streets run beside other streets: a sidewalk or a path next to a road, drawn as its own line in OSM.
 */
import { PARAMS } from "../params.js";
import { BESIDE_MAIN_ROAD, isMainRoad } from "../routing/streetProperties.js";
import type { StreetGraph } from "./cityTypes.js";
import { METERS_PER_DEGREE } from "./geo.js";

/** lat1, lng1, lat2, lng2 */
export type Segment = [number, number, number, number];

const CELL_DEG = 0.0005; // about 55 m north-south
const MIN_PARALLEL = Math.cos((30 * Math.PI) / 180);

/** Metres from point p to segment s (flat approximation, fine at street scale). */
function pointSegmentMeters(p: [number, number], s: Segment): number {
  const kx = METERS_PER_DEGREE * Math.cos((p[0] * Math.PI) / 180);
  const ax = (s[1] - p[1]) * kx, ay = (s[0] - p[0]) * METERS_PER_DEGREE;
  const bx = (s[3] - p[1]) * kx, by = (s[2] - p[0]) * METERS_PER_DEGREE;
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
  return Math.hypot(ax + t * dx, ay + t * dy);
}

/** |cos| of the angle between two segments; 1 = parallel. */
function parallelness(a: Segment, b: Segment): number {
  const k = Math.cos((a[0] * Math.PI) / 180);
  const ax = (a[3] - a[1]) * k, ay = a[2] - a[0];
  const bx = (b[3] - b[1]) * k, by = b[2] - b[0];
  const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
  return la === 0 || lb === 0 ? 0 : Math.abs(ax * bx + ay * by) / (la * lb);
}

/** The streets whose tags pass `keep`, found by place. */
export class SegmentIndex {
  private cells = new Map<string, Segment[]>();

  constructor(graph: StreetGraph, keep: (tags: Record<string, string>) => boolean, private maxMeters: number) {
    const kept = graph.tagSets.map(keep);
    const pad = maxMeters / METERS_PER_DEGREE;
    for (let n = 0; n < graph.nodeCount; n++) {
      for (let k = graph.adjStart[n]; k < graph.adjStart[n + 1]; k++) {
        const to = graph.adjTo[k];
        if (to < n || !kept[graph.edgeTagSet[graph.adjEdge[k]]]) continue; // each edge once
        const seg: Segment = [graph.lat[n], graph.lng[n], graph.lat[to], graph.lng[to]];
        const lat0 = Math.floor((Math.min(seg[0], seg[2]) - pad) / CELL_DEG), lat1 = Math.floor((Math.max(seg[0], seg[2]) + pad) / CELL_DEG);
        const lng0 = Math.floor((Math.min(seg[1], seg[3]) - pad * 2) / CELL_DEG), lng1 = Math.floor((Math.max(seg[1], seg[3]) + pad * 2) / CELL_DEG);
        for (let a = lat0; a <= lat1; a++) {
          for (let b = lng0; b <= lng1; b++) {
            const list = this.cells.get(`${a},${b}`);
            if (list) list.push(seg);
            else this.cells.set(`${a},${b}`, [seg]);
          }
        }
      }
    }
  }

  /** True when one of the streets lies within maxMeters of the middle of s and is roughly parallel to it (a crossing street is not). */
  runsBeside(s: Segment): boolean {
    const mid: [number, number] = [(s[0] + s[2]) / 2, (s[1] + s[3]) / 2];
    const list = this.cells.get(`${Math.floor(mid[0] / CELL_DEG)},${Math.floor(mid[1] / CELL_DEG)}`);
    return !!list?.some((x) => pointSegmentMeters(mid, x) <= this.maxMeters && parallelness(s, x) >= MIN_PARALLEL);
  }
}

/**
 * Marks every street that runs beside a main road (params.besideMainRoadMeters), so a sidewalk or a path right next to
 * the cars does not count as away from traffic. New tag sets are added; existing ones are not changed. Returns how many
 * edges were marked.
 */
export function markBesideMainRoads(graph: StreetGraph): number {
  const main = new SegmentIndex(graph, isMainRoad, PARAMS.besideMainRoadMeters.value);
  const isMain = graph.tagSets.map(isMainRoad);
  const added = new Map<number, number>();
  let marked = 0;
  for (let n = 0; n < graph.nodeCount; n++) {
    for (let k = graph.adjStart[n]; k < graph.adjStart[n + 1]; k++) {
      const to = graph.adjTo[k], e = graph.adjEdge[k], old = graph.edgeTagSet[e];
      if (to < n || isMain[old] || old >= isMain.length) continue;
      if (!main.runsBeside([graph.lat[n], graph.lng[n], graph.lat[to], graph.lng[to]])) continue;
      let ts = added.get(old);
      if (ts === undefined) {
        ts = graph.tagSets.length;
        graph.tagSets.push({ ...graph.tagSets[old], [BESIDE_MAIN_ROAD]: "yes" });
        added.set(old, ts);
      }
      graph.edgeTagSet[e] = ts;
      marked++;
    }
  }
  return marked;
}
