import { test } from "node:test";
import assert from "node:assert/strict";
import { buildStreetGraph } from "../src/data/cityStore.js";
import type { CityData, OsmPlace } from "../src/data/cityTypes.js";
import { canFit } from "../src/places/candidates.js";
import { planWalk } from "../src/planning/planWalk.js";
import type { Item, StreetPreference } from "../src/types.js";

/**
 * Three points on a line, 500 m apart: start (0), a place (1), end (2). Between neighbours there is a main road and a
 * quiet street that is 10 % longer. No Google types and no wishes, so nothing outside is called.
 */
function city(places: OsmPlace[]): CityData {
  const step = 500 / 111_195;
  const lat = Float64Array.from([46.5, 46.5 + step, 46.5 + 2 * step]);
  const lng = new Float64Array(3).fill(23.5);
  const edges = [[0, 1, 500, 0], [1, 2, 500, 0], [0, 1, 550, 1], [1, 2, 550, 1]];
  const graph = buildStreetGraph({
    lat, lng,
    edgeA: Int32Array.from(edges, (e) => e[0]),
    edgeB: Int32Array.from(edges, (e) => e[1]),
    edgeLength: Float32Array.from(edges, (e) => e[2]),
    edgeTagSet: Int32Array.from(edges, (e) => e[3]),
    edgeWayId: Float64Array.from(edges, (_, i) => i + 1),
    tagSets: [{ highway: "primary" }, { highway: "pedestrian" }],
  });
  return {
    config: { id: "t", name: "Test", extractUrl: "", bbox: { south: 46, west: 23, north: 47, east: 24 } },
    graph,
    places,
    placesMatching: (tags) => places.filter((p) => Object.entries(tags).every(([k, v]) => p.tags[k] === v)),
  };
}
const at = (id: string, tags: Record<string, string>): OsmPlace => ({ id, lat: 46.5 + 500 / 111_195, lng: 23.5, name: id, tags, presetId: "x" });
const item = (id: string, tags: Record<string, string>, over: Partial<Item> = {}): Item => ({
  id, phrase: id, label: id, search: [id], details: "", osm: [{ presetId: id, name: id, tags }], googleTypes: [], required: true, order: null,
  count: 1, pace: "normal", stayMinutes: 5, stayFixed: true, ...over,
});
const start = { lat: 46.5, lng: 23.5, label: "A" };
const end = { lat: 46.5 + 1000 / 111_195, lng: 23.5, label: "B" };
const quiet: StreetPreference[] = [{ property: "quiet", label: "Quiet", mode: "prefer" }];
const bank = { amenity: "bank" };

test("a street wish is followed when there is time", async () => {
  const r = await planWalk(city([at("Bank", bank)]), { origin: start, destination: end, budgetMinutes: 30, items: [item("bank", bank)], street: quiet });
  assert.equal(r.stops.length, 1);
  assert.equal(r.legs.reduce((s, l) => s + l.meters, 0), 1100);
  assert.deepEqual(r.notices, []);
});

test("a street wish does not cost a required stop: it is followed less closely, and the plan says so", async () => {
  // Main road: 12 min + 5 at the bank = 17. Quiet street: 13.2 + 5 = 18.2, over the 17.5 minutes.
  const r = await planWalk(city([at("Bank", bank)]), { origin: start, destination: end, budgetMinutes: 17.5, items: [item("bank", bank)], street: quiet });
  assert.deepEqual(r.stops.map((s) => s.name), ["Bank"]);
  assert.equal(r.totals.withinBudget, true);
  assert.ok(r.notices.some((n) => n.includes("less closely")));
});

test("an optional stop does not weaken the street wish", async () => {
  const r = await planWalk(city([at("Bank", bank)]), { origin: start, destination: end, budgetMinutes: 17.5, items: [item("bank", bank, { required: false })], street: quiet });
  assert.equal(r.stops.length, 0);
  assert.equal(r.legs[0].meters, 1100);
  assert.deepEqual(r.notices, []);
});

test("one place found for two items is planned once", async () => {
  const cafe = { amenity: "cafe" };
  const both = [item("coffee", cafe), item("lunch", cafe)];
  const req = { origin: start, destination: end, budgetMinutes: 60, items: both, street: [] };
  const one = await planWalk(city([at("Refo", cafe)]), req);
  assert.equal(one.stops.length, 1);
  assert.equal(one.skipped[0].reason, "already_used");
  const two = await planWalk(city([at("Refo", cafe), at("Olivo", cafe)]), req);
  assert.deepEqual(two.stops.map((s) => s.name).sort(), ["Olivo", "Refo"]);
});

test("the opening-hours check ends even when the stay is not a number", () => {
  const hours = { periods: [{ open: { day: 1, hour: 9, minute: 0 }, close: { day: 1, hour: 10, minute: 0 } }], utcOffsetMinutes: 0 };
  assert.equal(canFit(start, hours, start, end, 60, NaN, 0), "closed");
});
