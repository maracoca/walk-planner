import { test } from "node:test";
import assert from "node:assert/strict";
import { buildStreetGraph } from "../src/data/cityStore.js";
import { haversineMeters } from "../src/data/geo.js";
import type { StreetGraph } from "../src/data/cityTypes.js";
import { answerTag, chooseQuestions, streetQuestions, type StreetQuestion, unknownProperties } from "../src/osm/streetQuestions.js";
import { applyAnswer } from "../src/osm/answerStore.js";
import { changesetXml, uploadAnswers, wayXml, type OsmConfig, type StreetAnswer } from "../src/osm/osmClient.js";
import type { Path } from "../src/routing/router.js";

// A straight line of 5 nodes about 100 m apart: way 11 (a road with nothing known) for 2 edges, way 22 (everything
// known) for 1, way 33 (a footway with unknown lighting and surface) for 1 edge.
const d = 0.0009;
function lineGraph(): StreetGraph {
  const lat = Float64Array.from([0, 1, 2, 3, 4].map((i) => 46.5 + i * d));
  const lng = new Float64Array(5).fill(23.5);
  const pairs = [[0, 1], [1, 2], [2, 3], [3, 4]];
  return buildStreetGraph({
    lat,
    lng,
    edgeA: Int32Array.from(pairs, (p) => p[0]),
    edgeB: Int32Array.from(pairs, (p) => p[1]),
    edgeLength: Float32Array.from(pairs, ([a, b]) => haversineMeters(lat[a], lng[a], lat[b], lng[b])),
    edgeTagSet: Int32Array.from([0, 0, 1, 2]),
    edgeWayId: Float64Array.from([11, 11, 22, 33]),
    tagSets: [
      { highway: "residential", name: "Strada A" },
      { highway: "residential", lit: "yes", surface: "asphalt", sidewalk: "both" },
      { highway: "footway" },
    ],
  });
}

const walk: Path = { nodes: [0, 1, 2, 3, 4], edges: [0, 1, 2, 3], meters: 400 };

test("asks only about streets with something unknown, longest first, one entry per way", () => {
  const qs = streetQuestions(lineGraph(), [walk]);
  assert.deepEqual(qs.map((q) => q.wayId), [11, 33]);
  assert.deepEqual(qs[0].properties, ["lit", "surface", "sidewalk"]);
  assert.deepEqual(qs[1].properties, ["lit", "surface"], "no sidewalk question on a footway");
  assert.equal(qs[0].name, "Strada A");
  assert.equal(qs[0].segments.length, 1);
  assert.equal(qs[0].segments[0].length, 3);
  assert.ok(qs[0].meters > qs[1].meters);
});

test("with the street model, the least sure street and property come first", () => {
  const chances: Record<number, Record<string, number>> = { 11: { lit: 0.95, paved: 0.9, sidewalk: 0.7 }, 33: { lit: 0.5, paved: 0.99 } };
  const qs = streetQuestions(lineGraph(), [walk], { chance: (w, q) => chances[w]?.[q] ?? null });
  assert.deepEqual(qs.map((q) => q.wayId), [33, 11], "way 33 (a 50 % chance) before the longer way 11");
  assert.deepEqual(qs[0].properties, ["lit", "surface"]);
  assert.deepEqual(qs[1].properties, ["sidewalk", "surface", "lit"]);
  assert.deepEqual(qs[1].chances, { lit: 0.95, surface: 0.9, sidewalk: 0.7 });

  const onlyOne = streetQuestions(lineGraph(), [walk], { chance: (w, q) => (w === 33 && q === "lit" ? 0.99 : null) });
  assert.deepEqual(onlyOne.map((q) => q.wayId), [33, 11], "streets with a chance before streets without");
  assert.equal(onlyOne[1].chances, undefined);
});

test("the few questions go to the least sure streets, one per street name, far enough apart", () => {
  const q = (wayId: number, atMeters: number, name: string | null = null): StreetQuestion => ({ wayId, atMeters, name, properties: ["lit"], meters: 100, segments: [] });
  // Least sure first, as streetQuestions returns them.
  const list = [q(1, 0), q(2, 900), q(3, 800), q(4, 350, "Strada A"), q(5, 1300, "Strada A"), q(6, 1700, "Strada B"), q(7, 2500)];
  assert.deepEqual(chooseQuestions(list).map((x) => x.wayId), [1, 2, 4], "way 3 is too close to way 2");
  assert.deepEqual(chooseQuestions(list.slice(3)).map((x) => x.wayId), [4, 6, 7], "Strada A once");
  assert.deepEqual(chooseQuestions([]), []);
});

test("each street knows how far along the walk it starts", () => {
  const at = Object.fromEntries(streetQuestions(lineGraph(), [walk]).map((x) => [x.wayId, x.atMeters]));
  assert.equal(at[11], 0);
  assert.ok(Math.abs(at[33] - 300) < 3);
});

test("no questions when the city was built without way ids", () => {
  const g = lineGraph();
  delete g.edgeWayId;
  assert.deepEqual(streetQuestions(g, [walk]), []);
});

test("an answer is applied to every edge of the way and the street is not asked again", () => {
  const g = lineGraph();
  assert.equal(applyAnswer(g, { wayId: 11, property: "lit", value: "no" }), 2);
  assert.equal(g.tagSets[g.edgeTagSet[0]].lit, "no");
  assert.equal(g.tagSets[g.edgeTagSet[0]].name, "Strada A");
  assert.equal(g.tagSets[0].lit, undefined, "existing tag sets are not changed");
  assert.deepEqual(streetQuestions(g, [walk])[0].properties, ["surface", "sidewalk"]);
  applyAnswer(g, { wayId: 11, property: "surface", value: "yes" });
  applyAnswer(g, { wayId: 11, property: "sidewalk", value: "one_side" });
  assert.equal(g.tagSets[g.edgeTagSet[0]].surface, "paved");
  assert.equal(g.tagSets[g.edgeTagSet[0]].sidewalk, "yes", "one side is kept in the app's data");
  assert.deepEqual(streetQuestions(g, [walk]).map((q) => q.wayId), [33]);
});

test("what is unknown depends on the kind of way", () => {
  assert.deepEqual(unknownProperties({ highway: "footway" }), ["lit", "surface"]);
  assert.deepEqual(unknownProperties({ highway: "steps" }), ["lit"]);
  assert.deepEqual(unknownProperties({ highway: "service" }), ["lit", "surface"]);
  assert.deepEqual(unknownProperties({ highway: "secondary", lit: "no", "sidewalk:right": "separate" }), ["surface"]);
});

test("answers map to OSM tags; one side of a sidewalk stays in the app", () => {
  assert.deepEqual(answerTag("surface", "no"), { key: "surface", value: "unpaved", upload: true });
  assert.deepEqual(answerTag("sidewalk", "none"), { key: "sidewalk", value: "no", upload: true });
  assert.deepEqual(answerTag("sidewalk", "both"), { key: "sidewalk", value: "both", upload: true });
  assert.equal(answerTag("sidewalk", "one_side").upload, false);
});

// The road of lineGraph plus one more sidewalk way (44): either alongside the road, about 8 m east of it,
// or crossing it at node 2.
function withSidewalk(parallel: boolean): StreetGraph {
  const lat = [0, 1, 2, 3, 4].map((i) => 46.5 + i * d);
  const lng = [23.5, 23.5, 23.5, 23.5, 23.5];
  if (parallel) lat.push(46.5 + 0.5 * d, 46.5 + 2.5 * d), lng.push(23.5001, 23.5001);
  else lat.push(46.5 + 2 * d, 46.5 + 2 * d), lng.push(23.50007, 23.5012);
  const pairs = [[0, 1], [1, 2], [2, 3], [3, 4], [5, 6]];
  return buildStreetGraph({
    lat: Float64Array.from(lat),
    lng: Float64Array.from(lng),
    edgeA: Int32Array.from(pairs, (p) => p[0]),
    edgeB: Int32Array.from(pairs, (p) => p[1]),
    edgeLength: Float32Array.from(pairs, ([a, b]) => haversineMeters(lat[a], lng[a], lat[b], lng[b])),
    edgeTagSet: Int32Array.from([0, 0, 1, 2, 3]),
    edgeWayId: Float64Array.from([11, 11, 22, 33, 44]),
    tagSets: [
      { highway: "residential", name: "Strada A" },
      { highway: "residential", lit: "yes", surface: "asphalt", sidewalk: "both" },
      { highway: "footway" },
      { highway: "footway", footway: "sidewalk" },
    ],
  });
}

test("no sidewalk question when a sidewalk runs alongside as its own path; a crossing one does not count", () => {
  const along = streetQuestions(withSidewalk(true), [walk]).find((q) => q.wayId === 11)!;
  assert.deepEqual(along.properties, ["lit", "surface"]);
  const crossing = streetQuestions(withSidewalk(false), [walk]).find((q) => q.wayId === 11)!;
  assert.deepEqual(crossing.properties, ["lit", "surface", "sidewalk"]);
});

test("XML is escaped and keeps every node and tag", () => {
  assert.match(changesetXml('a "b" & <c>'), /v="a &quot;b&quot; &amp; &lt;c&gt;"/);
  const xml = wayXml({ id: 5, version: 3, nodes: [1, 2], tags: { highway: "footway", lit: "yes" } }, 99);
  assert.equal(xml, '<osm><way id="5" version="3" changeset="99"><nd ref="1"/><nd ref="2"/><tag k="highway" v="footway"/><tag k="lit" v="yes"/></way></osm>');
});

function fakeOsm(ways: Record<number, { version: number; tags: Record<string, string> }>, conflictOnce = new Set<number>()) {
  const calls: string[] = [];
  const bodies: string[] = [];
  const fetchFn = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const method = init?.method ?? "GET";
    calls.push(`${method} ${u.replace(/^https:\/\/[^/]+/, "")}`);
    if (typeof init?.body === "string") bodies.push(init.body);
    const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
    let m = u.match(/\/way\/(\d+)\.json$/);
    if (m) {
      const w = ways[Number(m[1])];
      return w ? json({ elements: [{ type: "way", id: Number(m[1]), version: w.version, nodes: [1, 2], tags: w.tags }] }) : new Response("", { status: 410 });
    }
    if (u.endsWith("/changeset/create")) return new Response("777", { status: 200 });
    m = u.match(/\/way\/(\d+)$/);
    if (m && method === "PUT") {
      const id = Number(m[1]);
      if (conflictOnce.delete(id)) {
        ways[id].version++;
        return new Response("Version mismatch", { status: 409 });
      }
      ways[id].version++;
      return new Response(String(ways[id].version), { status: 200 });
    }
    if (u.endsWith("/close")) return new Response("", { status: 200 });
    return new Response("", { status: 404 });
  }) as typeof fetch;
  return { fetchFn, calls, bodies };
}

const cfg = (upload: boolean): OsmConfig => ({ server: "https://osm.test", clientId: "x", clientSecret: null, upload });
const ans = (wayId: number, value: StreetAnswer["value"], property: StreetAnswer["property"] = "lit"): StreetAnswer => ({
  wayId, property, value, answeredAt: "2026-11-19T18:00:00Z",
});

test("upload: one changeset, existing values are never overwritten, deleted ways skipped, changeset closed", async () => {
  const osm = fakeOsm({ 1: { version: 4, tags: { highway: "residential" } }, 2: { version: 1, tags: { highway: "footway", lit: "no" } } });
  const r = await uploadAnswers(cfg(true), "tok", [ans(1, "yes"), ans(2, "yes"), ans(3, "no")], osm.fetchFn);
  assert.equal(r.mode, "upload");
  assert.equal(r.changesetId, 777);
  assert.deepEqual(r.applied.map((a) => a.wayId), [1]);
  assert.deepEqual(r.skipped.map((s) => s.wayId), [2, 3]);
  assert.match(r.skipped[0].reason, /someone else/);
  assert.equal(osm.calls.filter((c) => c.endsWith("/changeset/create")).length, 1);
  assert.ok(osm.calls.at(-1)!.endsWith("/changeset/777/close"));
  assert.ok(osm.bodies.some((b) => b.includes('<way id="1" version="4" changeset="777">') && b.includes('<tag k="lit" v="yes"/>')));
});

test("upload: a version conflict re-reads the way and retries once", async () => {
  const osm = fakeOsm({ 1: { version: 4, tags: { highway: "residential" } } }, new Set([1]));
  const r = await uploadAnswers(cfg(true), "tok", [ans(1, "no")], osm.fetchFn);
  assert.deepEqual(r.applied.map((a) => a.wayId), [1]);
  assert.ok(osm.bodies.some((b) => b.includes('version="5"')));
});

test("dry run writes nothing and opens no changeset; the last answer for a way wins", async () => {
  const osm = fakeOsm({ 1: { version: 4, tags: { highway: "residential" } } });
  const r = await uploadAnswers(cfg(false), "tok", [ans(1, "yes"), ans(1, "no")], osm.fetchFn);
  assert.equal(r.mode, "dry-run");
  assert.equal(r.changesetId, null);
  assert.deepEqual(r.applied.map((a) => a.value), ["no"]);
  assert.ok(osm.calls.every((c) => c.startsWith("GET")));
  assert.match(r.preview![0], /<tag k="lit" v="no"\/>/);
});

test("no changeset is opened when nothing needs uploading", async () => {
  const osm = fakeOsm({ 2: { version: 1, tags: { lit: "yes" } } });
  const r = await uploadAnswers(cfg(true), "tok", [ans(2, "yes")], osm.fetchFn);
  assert.equal(r.changesetId, null);
  assert.equal(r.skipped[0].reason, "already recorded");
  assert.ok(!osm.calls.some((c) => c.includes("changeset")));
});

test("surface and sidewalk answers are written as OSM values; one side is kept in the app only", async () => {
  const osm = fakeOsm({ 1: { version: 2, tags: { highway: "residential" } }, 2: { version: 1, tags: { highway: "residential" } } });
  const r = await uploadAnswers(cfg(true), "tok", [ans(1, "yes", "surface"), ans(1, "both", "sidewalk"), ans(2, "one_side", "sidewalk")], osm.fetchFn);
  assert.deepEqual(r.applied.map((a) => `${a.wayId}:${a.property}`), ["1:surface", "1:sidewalk"]);
  assert.deepEqual(r.appOnly.map((a) => a.wayId), [2]);
  assert.ok(osm.bodies.some((b) => b.includes('<tag k="surface" v="paved"/>')));
  assert.ok(osm.bodies.some((b) => b.includes('<tag k="sidewalk" v="both"/>')));
  assert.ok(!osm.calls.some((c) => c.includes("/way/2")), "an app-only answer is not even read from OSM");
  assert.match(osm.bodies[0], /Street surface surveyed on foot; Sidewalks surveyed on foot/);
});

test("a sidewalk mapped on one side by someone else is not overwritten", async () => {
  const osm = fakeOsm({ 1: { version: 2, tags: { highway: "residential", "sidewalk:left": "separate" } } });
  const r = await uploadAnswers(cfg(true), "tok", [ans(1, "none", "sidewalk")], osm.fetchFn);
  assert.equal(r.applied.length, 0);
  assert.match(r.skipped[0].reason, /sidewalk:left=separate by someone else/);
  assert.equal(r.changesetId, null);
});
