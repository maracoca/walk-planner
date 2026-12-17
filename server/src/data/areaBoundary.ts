/**
 * The outline of an area from an OSM boundary relation (e.g. the city of Paris), read from the same extract as the
 * streets. Used by the street-table export to mark which streets a city's own lamp list covers (docs/experiments.md,
 * E53): outside the city border the list is silent, which must not be read as "no lamp".
 *
 * Relations come last in an extract and point to ways, which point to nodes that came earlier, so the outline takes
 * three passes over the file. The result is saved in data/raw/<city>-area.json (not in git) and read from there next time.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createOSMStream } from "osm-pbf-parser-node";

/** The boundary's member ways as point lists [lat, lng][]; together they close into the area's rings. */
export interface Area { relationId: number; name: string; lines: Array<Array<[number, number]>> }

type Item = { type?: string; id: number; lat: number; lon: number; refs: number[]; members?: Array<{ type: string; ref: number; role: string }>; tags?: Record<string, string> };

async function readArea(extract: string, relationId: number): Promise<Area> {
  // Pass 1: the relation's outer and inner member ways.
  let name = "";
  const wayIds = new Set<number>();
  for await (const raw of createOSMStream(extract, { withTags: { node: false, way: false, relation: true } })) {
    const it = raw as Item;
    if (it.type !== "relation" || it.id !== relationId) continue;
    name = it.tags?.name ?? "";
    for (const m of it.members ?? []) if (m.type === "way" && (m.role === "outer" || m.role === "inner")) wayIds.add(m.ref);
    break;
  }
  if (!wayIds.size) throw new Error(`Boundary relation ${relationId} not found in ${extract}`);
  // Pass 2: the nodes of those ways.
  const wayRefs = new Map<number, number[]>();
  for await (const raw of createOSMStream(extract, { withTags: false })) {
    const it = raw as Item;
    if (it.type === "relation") break;
    if (it.type === "way" && wayIds.has(it.id)) wayRefs.set(it.id, it.refs);
  }
  // Pass 3: where those nodes are.
  const need = new Set([...wayRefs.values()].flat());
  const at = new Map<number, [number, number]>();
  for await (const raw of createOSMStream(extract, { withTags: false })) {
    const it = raw as Item;
    if (!it.type) continue; // the file header
    if (it.type !== "node") break;
    if (need.has(it.id)) at.set(it.id, [it.lat, it.lon]);
  }
  const lines = [...wayRefs.values()].map((refs) => refs.map((r) => at.get(r)).filter((p): p is [number, number] => !!p));
  return { relationId, name, lines };
}

/** The area outline, from the saved file or read from the extract once. */
export async function loadArea(cityId: string, extract: string, relationId: number, rawDir: string): Promise<Area> {
  const file = path.join(rawDir, `${cityId}-area.json`);
  if (existsSync(file)) {
    const saved = JSON.parse(await readFile(file, "utf8")) as Area;
    if (saved.relationId === relationId) return saved;
  }
  console.log(`Reading the outline of OSM relation ${relationId} (three passes over the extract) ...`);
  const area = await readArea(extract, relationId);
  await mkdir(rawDir, { recursive: true });
  await writeFile(file, JSON.stringify(area));
  return area;
}

/**
 * Whether a point is inside the area (even-odd rule: a ray from the point crosses the outline an odd number of
 * times). Works on the member ways as they are, without joining them into rings, because together they close.
 */
export function insideArea(area: Area, lat: number, lng: number): boolean {
  let inside = false;
  for (const line of area.lines) {
    for (let i = 0; i + 1 < line.length; i++) {
      const [aLat, aLng] = line[i], [bLat, bLng] = line[i + 1];
      if (aLat > lat !== bLat > lat && lng < aLng + ((lat - aLat) * (bLng - aLng)) / (bLat - aLat)) inside = !inside;
    }
  }
  return inside;
}
