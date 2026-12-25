import { test } from "node:test";
import assert from "node:assert/strict";
import { buildStreetGraph } from "../src/data/cityStore.js";
import type { CityData, OsmPlace } from "../src/data/cityTypes.js";
import { canFit } from "../src/places/candidates.js";
import { planWalk, withoutWayBack } from "../src/planning/planWalk.js";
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

const cafe = { amenity: "cafe" };
/** Cafes at growing distances past the middle point, so the nearest is always the first choice. */
const cafes = ["A", "B", "C"].map((id, i) => ({ ...at(id, cafe), lat: 46.5 + 500 / 111_195 + i * 0.0002 }));
const coffee = { origin: start, destination: end, budgetMinutes: 60, items: [item("coffee", cafe)], street: [] };

test("asking for other places gives others, and the old one only when nothing else fits", async () => {
  const c = city(cafes);
  const names = async (avoid: string[]) => {
    const r = await planWalk(c, { ...coffee, choices: { avoid, choose: [] } }, { alternatives: true });
    return { names: r.stops.map((s) => s.name), notices: r.notices };
  };
  const first = (await names([])).names[0];
  const second = (await names([first])).names[0];
  assert.notEqual(second, first);
  const third = (await names([first, second])).names[0];
  assert.deepEqual([first, second, third].sort(), ["A", "B", "C"]);
  const again = await names([first, second, third]);
  assert.equal(again.names.length, 1, "the stop is not lost");
  assert.match(again.notices[0], /no other place fits/);
});

test("a stop can be changed for one of its alternatives; the other stops keep their places", async () => {
  const c = city([...cafes, at("Bank", bank)]);
  const req = { ...coffee, items: [item("coffee", cafe), item("bank", bank)] };
  const r = await planWalk(c, req, { alternatives: true });
  const stop = r.stops.find((s) => s.itemId === "coffee")!;
  assert.equal(stop.alternatives!.length, 2);
  assert.ok(!stop.alternatives!.some((a) => a.placeId === stop.placeId));
  assert.deepEqual(r.stops.find((s) => s.itemId === "bank")!.alternatives, [], "there is only one bank");
  const pick = stop.alternatives![1];
  const changed = await planWalk(c, { ...req, choices: { avoid: [pick.placeId], choose: [{ itemId: "coffee", placeId: pick.placeId }, { itemId: "bank", placeId: "Bank" }] } });
  assert.deepEqual(changed.stops.map((s) => s.name).sort(), ["Bank", pick.name].sort());
  assert.deepEqual(changed.notices, [], "a picked place wins over avoid");
});

test("places that do not fit the time are not offered", async () => {
  const far = { ...at("Far", cafe), lat: 46.5 + 1000 / 111_195 };
  const r = await planWalk(city([cafes[0], far]), { ...coffee, items: [item("coffee", cafe, { stayMinutes: 5 })], budgetMinutes: 17.2 }, { alternatives: true });
  for (const a of r.stops[0].alternatives!) {
    const again = await planWalk(city([cafes[0], far]), { ...coffee, items: [item("coffee", cafe, { stayMinutes: 5 })], budgetMinutes: 17.2, choices: { avoid: [], choose: [{ itemId: "coffee", placeId: a.placeId }] } });
    assert.deepEqual(again.stops.map((s) => s.name), [a.name]);
  }
});

test("a new route during a walk uses only the given places, and searches nothing", async () => {
  const c = city([...cafes, at("Bank", bank)]);
  const first = await planWalk(c, coffee);
  const stop = first.stops[0];
  // Google types and a wish would need the network; with given places neither is looked at.
  const items = [item("coffee", cafe, { googleTypes: ["cafe"], details: "with a terrace" })];
  const from = { lat: 46.5 + 100 / 111_195, lng: 23.5, label: "Here" };
  const places = [{ itemId: "coffee", placeId: stop.placeId, name: stop.name, lat: stop.lat, lng: stop.lng, source: stop.source, rating: null, ratingCount: null, address: null }];
  const again = await planWalk(c, { ...coffee, origin: from, items, places });
  assert.deepEqual(again.stops.map((s) => s.name), [stop.name]);
  assert.ok(again.totals.walkMinutes <= first.totals.walkMinutes);
  assert.deepEqual(again.notices, []);

  const unknown = await planWalk(c, { ...coffee, items, places: [{ ...places[0], placeId: "google:from-before-a-restart", name: "Zama" }] });
  assert.deepEqual(unknown.stops.map((s) => [s.name, s.openWholeStay]), [["Zama", null]]);
  const none = await planWalk(c, { ...coffee, items: [], places: [] });
  assert.equal(none.stops.length, 0);
});

test("a new route does not first go back to the last corner", () => {
  const at = (north: number, east = 0): [number, number] => [46.5 + north / 111_195, 23.5 + east / (111_195 * Math.cos((46.5 * Math.PI) / 180))];
  // On the street 60 m past the corner at 0; the route goes back to it and then on to 100 and 200.
  const back = withoutWayBack([at(60, 5), at(0), at(100), at(200)], 60 + 200);
  assert.equal(back.points.length, 4);
  assert.ok(Math.abs(back.points[1][0] - at(60)[0]) < 1e-7);
  assert.ok(Math.abs(back.meters - 145) < 1, `${back.meters}`);
  // The route really goes the other way, or along a street the user is not on: nothing to cut.
  for (const points of [[at(60, 5), at(0), at(-100)], [at(60, 80), at(0), at(100)]]) assert.deepEqual(withoutWayBack(points, 160), { points, meters: 160 });
});
