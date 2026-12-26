import { test } from "node:test";
import assert from "node:assert/strict";
import { markBesideMainRoads } from "../src/data/besideStreets.js";
import { buildStreetGraph } from "../src/data/cityStore.js";
import type { CityData } from "../src/data/cityTypes.js";
import { parseStreetRoutesRequest } from "../src/planning/planRequest.js";
import { planWalk } from "../src/planning/planWalk.js";
import { streetRoutes, type StreetRoutesRequest } from "../src/planning/streetRoutes.js";
import { BESIDE_MAIN_ROAD } from "../src/routing/streetProperties.js";
import type { StreetPreference } from "../src/types.js";

const LAT = 46.5, LNG = 23.5;
const north = (m: number) => LAT + m / 111_195;
const east = (m: number) => LNG + m / (111_195 * Math.cos((LAT * Math.PI) / 180));

/**
 * From (0, 0) to (0, 1000 m): a main road; a footpath 12 m beside it; a residential street 150 m to the east.
 */
function city(): CityData {
  const at: Array<[number, number]> = [[0, 0], [0, 500], [0, 1000], [12, 10], [12, 500], [12, 990], [150, 50], [150, 500], [150, 950]];
  const edges: Array<[number, number, number]> = [[0, 1, 0], [1, 2, 0], [0, 3, 1], [3, 4, 1], [4, 5, 1], [5, 2, 1], [0, 6, 2], [6, 7, 2], [7, 8, 2], [8, 2, 2]];
  const length = ([a, b]: [number, number, number]) => Math.hypot(at[a][0] - at[b][0], at[a][1] - at[b][1]);
  const graph = buildStreetGraph({
    lat: Float64Array.from(at, (p) => north(p[1])),
    lng: Float64Array.from(at, (p) => east(p[0])),
    edgeA: Int32Array.from(edges, (e) => e[0]),
    edgeB: Int32Array.from(edges, (e) => e[1]),
    edgeLength: Float32Array.from(edges, length),
    edgeTagSet: Int32Array.from(edges, (e) => e[2]),
    edgeWayId: Float64Array.from(edges, (_, i) => i + 1),
    tagSets: [{ highway: "primary", sidewalk: "no" }, { highway: "footway" }, { highway: "residential" }],
  });
  markBesideMainRoads(graph);
  return {
    config: { id: "t", name: "Test", extractUrl: "", bbox: { south: 46, west: 23, north: 47, east: 24 } },
    graph,
    places: [],
    placesMatching: () => [],
  };
}
const prefer = (property: StreetPreference["property"]): StreetPreference => ({ property, label: property, mode: "prefer" });
const start = { lat: north(0), lng: east(0), stayMinutes: 0, placeId: null };
const end = { lat: north(1000), lng: east(0), stayMinutes: 0, placeId: null };
const ask = (over: Partial<StreetRoutesRequest>): StreetRoutesRequest => ({ points: [start, end], street: [], budgetMinutes: null, onTheWay: false, ...over });

test("a path beside a main road is marked, a street 150 m away is not", () => {
  const g = city().graph;
  const beside = Array.from({ length: g.edgeCount }, (_, e) => g.tagSets[g.edgeTagSet[e]][BESIDE_MAIN_ROAD] === "yes");
  assert.deepEqual(beside, [false, false, false, true, true, false, false, false, false, false]);
});

test("the slider goes from the fastest way to the quiet street; the path beside the road is not a place of its own", () => {
  const r = streetRoutes(city(), ask({ street: [prefer("quiet")] }));
  assert.equal(r.routes.length, 2);
  const share = r.routes.map((x) => x.coverage[0].goodPercent);
  assert.ok(share[0] < 10 && share[1] === 100, share.join());
  assert.ok(r.routes[1].meters > r.routes[0].meters);
});

test("the other side of the same road is taken at once instead of getting a place", () => {
  const r = streetRoutes(city(), ask({ street: [prefer("sidewalk")] }));
  assert.equal(r.routes.length, 1);
  assert.equal(r.routes[0].coverage[0].goodPercent, 100, "the footpath, not the road without a sidewalk");
});

test("without wishes there is only the fastest way", () => {
  const r = streetRoutes(city(), ask({}));
  assert.equal(r.routes.length, 1);
  assert.equal(r.routes[0].meters, 1000);
});

test("a longer route is offered only when it fits the time", () => {
  // The main road takes 12 min, the quiet street about 14.6.
  const tight = streetRoutes(city(), ask({ street: [prefer("quiet")], budgetMinutes: 13 }));
  assert.equal(tight.routes.length, 1);
  assert.equal(tight.noTime, true);
  assert.equal(streetRoutes(city(), ask({ street: [prefer("quiet")], budgetMinutes: 16 })).routes.length, 2);
});

test("the route on screen always has a place, and a chosen strength plans the same route again", async () => {
  const c = city(), street = [prefer("quiet")];
  const origin = { lat: start.lat, lng: start.lng, label: "A" }, destination = { lat: end.lat, lng: end.lng, label: "B" };
  const request = { origin, destination, budgetMinutes: null, items: [], street };
  const plan = await planWalk(c, request);
  const r = streetRoutes(c, ask({ street, strength: plan.streetStrength }));
  assert.deepEqual(r.routes[r.at].legs, plan.legs);
  for (const x of r.routes) {
    const again = await planWalk(c, { ...request, street: r.street, streetStrength: x.strength });
    assert.deepEqual(again.legs, x.legs);
  }
});

test("the request is checked", () => {
  const ok = { points: [{ lat: 46.5, lng: 23.5 }, { lat: 46.51, lng: 23.5 }], street: [] };
  assert.equal(parseStreetRoutesRequest(ok).points[0].stayMinutes, 0);
  assert.throws(() => parseStreetRoutesRequest({ ...ok, points: [ok.points[0]] }), /at least a start/);
  assert.throws(() => parseStreetRoutesRequest({ ...ok, strength: 0 }), /strength/);
  assert.throws(() => parseStreetRoutesRequest({ ...ok, strength: NaN }), /strength/);
  assert.throws(() => parseStreetRoutesRequest({ ...ok, points: [{ lat: 1 }, ok.points[1]] }), /coordinates/);
});
