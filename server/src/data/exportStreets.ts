/**
 * Exports one row per walkable OSM way of a city, for learning missing street
 * properties (docs/experiments.md, E31).
 *
 *   npm run export:streets -- cluj-napoca
 *
 * Reads the same OSM extract as the city build (data/raw/) and writes
 * data/ml/<city>-streets.csv. Columns:
 *   - y_lit, y_paved, y_sidewalk: the answers to learn (1 good, 0 bad, empty = unknown),
 *     judged with the router's own rules; y_sidewalk only where a sidewalk is a question (roads).
 *   - raw_*: the mapped values behind the answers, for checking only.
 *     Never use y_* or raw_* as features.
 *   - everything else: features (the way's other tags, its shape and place, what is near it).
 *   - lamp_list_covers: 1 when the way's middle is inside the area the city's lamp list covers (the OSM boundary
 *     relation lampInventory.areaRelation), 0 outside; empty in cities without a list. Outside it the
 *     city_lamp columns say nothing.
 *   - city_lamp_m, city_lamp_parkhours_m: only for cities with their own lamp list (cities.json lampInventory,
 *     src/data/lampInventory.ts): metres from the way to the nearest listed lamp lit every night / lit only during
 *     park hours, empty when none is within LAMP_LIST_SEARCH_M (and in every row of other cities). Tunnel ways only
 *     look at tunnel lamps, other ways only at the rest. A second source of lit answers, for checking OSM's and
 *     for training; never a feature, since Cluj has no list.
 * Neighbour answers ("share of nearby lit streets") are not written: they must be computed
 * in the notebook from the training streets only, or the test streets' answers leak in.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createOSMStream } from "osm-pbf-parser-node";
import { loadCityConfig } from "./buildCity.js";
import { haversineMeters, METERS_PER_DEGREE } from "./geo.js";
import { isWalkable } from "./walkable.js";
import { insideArea, loadArea, type Area } from "./areaBoundary.js";
import { loadLamps, type LampKind } from "./lampInventory.js";
import { answers, csvField, maxspeedKmh, otherTagCount, poiKind, sidewalkApplies, type PoiKind } from "./streetFeatures.js";

const SERVER_DIR = fileURLToPath(new URL("../../", import.meta.url));
const RAW_DIR = path.join(SERVER_DIR, "data", "raw");
const OUT_DIR = path.join(SERVER_DIR, "data", "ml");

/** A lamp this close to one of the way's points counts as standing along it. */
const LAMP_RADIUS_M = 20;
/** Shops, food places and stops this close to the way's middle count as near it. */
const NEARBY_RADIUS_M = 100;
const CELL_M = 100;
/**
 * How far to look for a lamp from the city's list. Only a search limit, not the "lit" rule: the notebook picks the
 * rule from how far lamps are from streets OSM marks lit and unlit. 100 m is more than half the width of the widest
 * Paris avenues (Champs-Elysees, about 70 m), so a street lit from its edges is never cut off.
 */
const LAMP_LIST_SEARCH_M = 100;

type Tags = Record<string, string>;
interface Way { id: number; tags: Tags; idx: number[] }

/** Points in square cells, so "what is within r metres" only looks at nearby cells. */
class PointGrid {
  private cells = new Map<string, Array<{ lat: number; lng: number; id: number }>>();
  constructor(private lngScale: number) {}
  private key(lat: number, lng: number): [number, number] {
    return [Math.floor((lat * METERS_PER_DEGREE) / CELL_M), Math.floor((lng * METERS_PER_DEGREE * this.lngScale) / CELL_M)];
  }
  add(lat: number, lng: number, id: number) {
    const [a, b] = this.key(lat, lng);
    const k = `${a},${b}`;
    let c = this.cells.get(k);
    if (!c) this.cells.set(k, (c = []));
    c.push({ lat, lng, id });
  }
  /** Calls fn for every point within r metres. */
  each(lat: number, lng: number, r: number, fn: (p: { lat: number; lng: number; id: number }) => void) {
    const [a, b] = this.key(lat, lng);
    const reach = Math.ceil(r / CELL_M);
    for (let i = a - reach; i <= a + reach; i++)
      for (let j = b - reach; j <= b + reach; j++)
        for (const p of this.cells.get(`${i},${j}`) ?? []) if (haversineMeters(lat, lng, p.lat, p.lng) <= r) fn(p);
  }
  /** Ids of points within r metres. */
  near(lat: number, lng: number, r: number, out: Set<number>) {
    const [a, b] = this.key(lat, lng);
    const reach = Math.ceil(r / CELL_M);
    for (let i = a - reach; i <= a + reach; i++)
      for (let j = b - reach; j <= b + reach; j++)
        for (const p of this.cells.get(`${i},${j}`) ?? []) if (haversineMeters(lat, lng, p.lat, p.lng) <= r) out.add(p.id);
  }
}

/** Metres from point p to segment a-b (all in local metres). */
function pointToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

async function exportCity(id: string) {
  const t0 = performance.now();
  const config = await loadCityConfig(id);
  const extract = path.join(RAW_DIR, path.basename(new URL(config.extractUrl).pathname));
  const b = config.bbox;
  const centre = config.benchArea ?? b;
  const cLat = (centre.south + centre.north) / 2;
  const cLng = (centre.west + centre.east) / 2;
  const lngScale = Math.cos((cLat * Math.PI) / 180);

  const nodeIndex = new Map<number, number>();
  const lat: number[] = [];
  const lng: number[] = [];
  const ways: Way[] = [];
  const grids: Record<PoiKind, PointGrid> = {
    lamp: new PointGrid(lngScale), shop: new PointGrid(lngScale), food: new PointGrid(lngScale), stop: new PointGrid(lngScale),
  };
  let pois = 0;

  for await (const raw of createOSMStream(extract)) {
    const item = raw as { type?: string; id: number; lat: number; lon: number; refs: number[]; tags?: Tags };
    if (item.type === "node") {
      if (item.lat < b.south || item.lat > b.north || item.lon < b.west || item.lon > b.east) continue;
      nodeIndex.set(item.id, lat.length);
      lat.push(item.lat);
      lng.push(item.lon);
      const kind = item.tags ? poiKind(item.tags) : null;
      if (kind) grids[kind].add(item.lat, item.lon, pois++);
    } else if (item.type === "way") {
      if (!item.tags || !isWalkable(item.tags)) continue;
      const idx = item.refs.map((r) => nodeIndex.get(r) ?? -1);
      if (idx.filter((i) => i >= 0).length < 2) continue;
      ways.push({ id: item.id, tags: item.tags, idx });
    } else if (item.type === "relation") {
      break; // relations come last and are not needed
    }
  }
  const tRead = performance.now();

  // The city's own lamp list, one grid per kind and tunnel / not tunnel.
  const lampGrids = new Map<string, PointGrid>();
  const lampKey = (kind: LampKind, tunnel: boolean) => `${kind}:${tunnel}`;
  let listArea: Area | null = null;
  if (config.lampInventory) {
    listArea = await loadArea(id, extract, config.lampInventory.areaRelation, RAW_DIR);
    console.log(`  lamp list area: OSM relation ${listArea.relationId} "${listArea.name}", ${listArea.lines.length} boundary ways`);
    const list = await loadLamps(id, config.lampInventory.url, b, RAW_DIR, config.lampInventory.format);
    for (const [i, l] of list.lamps.entries()) {
      const k = lampKey(l.kind, l.tunnel);
      if (!lampGrids.has(k)) lampGrids.set(k, new PointGrid(lngScale));
      lampGrids.get(k)!.add(l.lat, l.lng, i);
    }
    const n = (kind: LampKind) => list.lamps.filter((l) => l.kind === kind).length;
    console.log(`  lamp list (${config.lampInventory.source}, ${config.lampInventory.licence}): ${list.rows} rows, ` +
      `${n("night")} lit every night, ${n("parkHours")} park hours, ${list.skipped} not used`);
  }
  const toX = (la: number, lo: number): [number, number] => [lo * METERS_PER_DEGREE * lngScale, la * METERS_PER_DEGREE];
  /** Metres from the way's line to the nearest listed lamp of this kind; null when none within the search limit. */
  const nearestLamp = (pts: number[], kind: LampKind, tunnel: boolean): number | null => {
    const grid = lampGrids.get(lampKey(kind, tunnel));
    if (!grid) return null;
    let best = Infinity;
    for (let s = 0; s + 1 < pts.length; s++) {
      const a = pts[s], c = pts[s + 1];
      const [ax, ay] = toX(lat[a], lng[a]), [cx, cy] = toX(lat[c], lng[c]);
      const half = haversineMeters(lat[a], lng[a], lat[c], lng[c]) / 2;
      grid.each((lat[a] + lat[c]) / 2, (lng[a] + lng[c]) / 2, LAMP_LIST_SEARCH_M + half, (p) => {
        const [px, py] = toX(p.lat, p.lng);
        best = Math.min(best, pointToSegment(px, py, ax, ay, cx, cy));
      });
    }
    return best <= LAMP_LIST_SEARCH_M ? best : null;
  };

  // How many walkable ways meet at each point.
  const waysAt = new Uint16Array(lat.length);
  for (const w of ways) for (const i of new Set(w.idx)) if (i >= 0) waysAt[i]++;

  const header = [
    "way_id", "lat", "lng",
    "y_lit", "y_paved", "y_sidewalk", "sidewalk_applies",
    "raw_lit", "raw_surface", "raw_smoothness", "raw_sidewalk",
    "highway", "service", "footway", "maxspeed_kmh", "maxspeed_tag", "lanes", "oneway", "bridge", "tunnel", "layer",
    "has_name", "has_ref", "access", "foot", "bicycle", "other_tags",
    "length_m", "points", "straightness", "dist_centre_m", "start_ways", "end_ways", "crossings",
    "lamps_along", "shops_near", "food_near", "stops_near",
    "lamp_list_covers", "city_lamp_m", "city_lamp_parkhours_m",
  ];
  const rows: string[] = [header.join(",")];
  const summary = { ways: 0, lengthKm: 0, known: { lit: [0, 0], paved: [0, 0], sidewalk: [0, 0] } as Record<string, number[]>, sidewalkWays: 0, sidewalkKm: 0 };
  const byKnown: Record<string, { n: [number, number]; dist: [number, number]; hw: [Map<string, number>, Map<string, number>] }> = {};
  for (const k of ["lit", "paved", "sidewalk"]) byKnown[k] = { n: [0, 0], dist: [0, 0], hw: [new Map(), new Map()] };

  const tmp = new Set<number>();
  for (const w of ways) {
    const t = w.tags;
    const pts = w.idx.filter((i) => i >= 0);
    let len = 0;
    for (let i = 0; i + 1 < w.idx.length; i++) {
      const a = w.idx[i], c = w.idx[i + 1];
      if (a >= 0 && c >= 0) len += haversineMeters(lat[a], lng[a], lat[c], lng[c]);
    }
    const first = pts[0], last = pts[pts.length - 1];
    const straight = haversineMeters(lat[first], lng[first], lat[last], lng[last]);
    let sLat = 0, sLng = 0;
    for (const i of pts) { sLat += lat[i]; sLng += lng[i]; }
    const mLat = sLat / pts.length, mLng = sLng / pts.length;
    const dist = haversineMeters(mLat, mLng, cLat, cLng);
    const crossings = pts.slice(1, -1).filter((i) => waysAt[i] > 1).length;

    tmp.clear();
    for (const i of pts) grids.lamp.near(lat[i], lng[i], LAMP_RADIUS_M, tmp);
    const lamps = tmp.size;
    const count = (k: PoiKind) => { tmp.clear(); grids[k].near(mLat, mLng, NEARBY_RADIUS_M, tmp); return tmp.size; };

    const inTunnel = !!t.tunnel && t.tunnel !== "no";
    const listLamp = (kind: LampKind) => (lampGrids.size ? nearestLamp(pts, kind, inTunnel)?.toFixed(1) : undefined);

    const y = answers(t);
    const applies = sidewalkApplies(t);
    rows.push([
      w.id, mLat.toFixed(6), mLng.toFixed(6),
      y.lit, y.paved, y.sidewalk, applies,
      t.lit, t.surface, t.smoothness, t.sidewalk ?? t["sidewalk:both"],
      t.highway, t.service, t.footway, maxspeedKmh(t.maxspeed), t.maxspeed, t.lanes, t.oneway, t.bridge ? 1 : 0, t.tunnel ? 1 : 0, t.layer,
      !!t.name, !!t.ref, t.access, t.foot, t.bicycle, otherTagCount(t),
      len.toFixed(1), pts.length, len > 0 ? (straight / len).toFixed(3) : "", dist.toFixed(0), waysAt[first], waysAt[last], crossings,
      lamps, count("shop"), count("food"), count("stop"),
      listArea ? insideArea(listArea, mLat, mLng) : undefined, listLamp("night"), listLamp("parkHours"),
    ].map(csvField).join(","));

    summary.ways++;
    summary.lengthKm += len / 1000;
    if (applies) { summary.sidewalkWays++; summary.sidewalkKm += len / 1000; }
    for (const k of ["lit", "paved", "sidewalk"] as const) {
      if (k === "sidewalk" && !applies) continue;
      const known = y[k] !== null ? 1 : 0;
      if (known) { summary.known[k][0]++; summary.known[k][1] += len / 1000; }
      const s = byKnown[k];
      s.n[known]++;
      s.dist[known] += dist;
      s.hw[known].set(t.highway, (s.hw[known].get(t.highway) ?? 0) + 1);
    }
  }

  await mkdir(OUT_DIR, { recursive: true });
  const file = path.join(OUT_DIR, `${id}-streets.csv`);
  await writeFile(file, rows.join("\n") + "\n");

  const pct = (a: number, b: number) => `${((100 * a) / b).toFixed(1)}%`;
  console.log(`\n${config.name}: ${summary.ways} walkable ways, ${summary.lengthKm.toFixed(0)} km -> ${file}`);
  console.log(`  read in ${((tRead - t0) / 1000).toFixed(0)} s, ${pois} points of interest`);
  for (const k of ["lit", "paved", "sidewalk"]) {
    const [n, km] = summary.known[k];
    const allN = k === "sidewalk" ? summary.sidewalkWays : summary.ways;
    const allKm = k === "sidewalk" ? summary.sidewalkKm : summary.lengthKm;
    const s = byKnown[k];
    const top = (m: Map<string, number>, total: number) =>
      [...m].sort((a, c) => c[1] - a[1]).slice(0, 4).map(([h, c]) => `${h} ${pct(c, total)}`).join(", ");
    console.log(`  ${k}${k === "sidewalk" ? " (roads only)" : ""}: known on ${n}/${allN} ways (${pct(n, allN)}), ${pct(km, allKm)} of length`);
    console.log(`     known:   mean distance to centre ${(s.dist[1] / Math.max(1, s.n[1])).toFixed(0)} m; ${top(s.hw[1], s.n[1])}`);
    console.log(`     unknown: mean distance to centre ${(s.dist[0] / Math.max(1, s.n[0])).toFixed(0)} m; ${top(s.hw[0], s.n[0])}`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const id = process.argv[2];
  if (!id) {
    console.error("Usage: npm run export:streets -- <city-id>");
    process.exit(1);
  }
  exportCity(id).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
