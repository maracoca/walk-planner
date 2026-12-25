import { test } from "node:test";
import assert from "node:assert/strict";
import { samePlace, type Candidate } from "../src/places/candidates.js";
import { bruteForce, cheapestInsertion, greedy, localSearch } from "../src/planning/baselines.js";
import { plan, type PlanInput, type PlanItem } from "../src/planning/planner.js";

const item = (over: Partial<PlanItem> = {}): PlanItem => ({ required: true, order: null, count: 1, stay: { preferred: 10, min: 10 }, ...over });
const line = (xs: number[]) => xs.map((a) => xs.map((b) => Math.abs(a - b)));

test("one place cannot serve two items, even when each item has its own point for it", () => {
  // The cafe at 5 is a candidate for both items (points 2 and 3); another one stands at 7.
  const input: PlanInput = {
    items: [item(), item()],
    candidates: [[{ point: 2, place: 2, rating: null }], [{ point: 3, place: 2, rating: null }, { point: 4, rating: null }]],
    minutes: line([0, 10, 5, 5, 7]),
    budgetMinutes: null,
  };
  for (const planner of [plan, bruteForce, greedy, cheapestInsertion, localSearch]) {
    assert.deepEqual(planner(input).stops.map((s) => s.point).sort(), [2, 4], planner.name);
  }
});

test("when the only place is taken by another stop, the plan says so", () => {
  const r = plan({
    items: [item(), item({ required: false })],
    candidates: [[{ point: 2, place: 2, rating: null }], [{ point: 3, place: 2, rating: null }]],
    minutes: line([0, 10, 5, 5]),
    budgetMinutes: null,
  });
  assert.deepEqual(r.stops.map((s) => s.itemIndex), [0]);
  assert.equal(r.missing[0].reason, "already_used");
});

test("with places shared between items the planner is still as good as brute force", () => {
  let seed = 7;
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let n = 0; n < 1500; n++) {
    const xy: Array<[number, number]> = [[0, 0], [20 * rand(), 20 * rand()]];
    const pool = Array.from({ length: 4 }, () => [20 * rand(), 20 * rand()] as [number, number]);
    const first = new Map<number, number>();
    const ordered = rand() < 0.3;
    const items = Array.from({ length: 3 }, (_, i) => item({ required: rand() < 0.7, order: ordered ? i + 1 : null, stay: { preferred: 5, min: 5 } }));
    const candidates = items.map(() =>
      [0, 1, 2, 3].filter(() => rand() < 0.6).map((p) => {
        xy.push(pool[p]);
        const point = xy.length - 1;
        if (!first.has(p)) first.set(p, point);
        return { point, place: first.get(p)!, rating: rand() < 0.5 ? 3 + 2 * rand() : null };
      }),
    );
    const minutes = xy.map((a) => xy.map((b) => Math.hypot(a[0] - b[0], a[1] - b[1])));
    const input: PlanInput = { items, candidates, minutes, budgetMinutes: rand() < 0.5 ? 25 + 40 * rand() : null };
    const value = (r: ReturnType<typeof plan>) => {
      const req = r.stops.filter((s) => items[s.itemIndex].required).length;
      const rating = r.stops.reduce((sum, s) => sum + (candidates[s.itemIndex][s.candidateIndex].rating ?? 0) * r.minutesPerStar, 0);
      return [req, r.stops.length - req, -(r.walkMinutes - rating)].map((x) => Math.round(x * 1e6) / 1e6);
    };
    const mine = plan(input);
    assert.deepEqual(value(mine), value(bruteForce(input)), `problem ${n}`);
    const used = mine.stops.map((s) => candidates[s.itemIndex][s.candidateIndex].place);
    assert.equal(new Set(used).size, used.length);
  }
});

test("the same place is recognised across sources", () => {
  const c = (over: Partial<Candidate>): Candidate => ({
    id: "x", name: "Cafe", lat: 46.77, lng: 23.59, rating: null, ratingCount: null, address: null, source: "osm", google: null,
    osmTags: null, hours: null, hoursSource: null, wish: null, osm: null, ...over,
  });
  const g = (id: string, name: string, osm: Candidate["osm"] = null, lat = 46.77) => c({ id, name, lat, google: {} as Candidate["google"], osm });
  const o = (id: string, name: string | null, lat = 46.77) => c({ id, name: name ?? "Cafe", lat, osm: { id, name } });
  assert.ok(samePlace(g("google:1", "MUD"), g("google:1", "MUD")));
  assert.ok(samePlace(g("google:1", "MUD", { id: "osm:n1", name: "MUD" }), o("osm:n1", "MUD")));
  assert.ok(samePlace(g("google:1", "MUD Specialty Coffee"), o("osm:n1", "MUD")), "a Google and an OSM entry of one cafe");
  assert.ok(samePlace(o("osm:n1", "MUD"), g("google:1", "MUD Specialty Coffee")), "in either order");
  assert.ok(!samePlace(g("google:1", "MUD"), g("google:2", "MUD")));
  assert.ok(!samePlace(g("google:1", "MUD"), o("osm:n1", "Olivo")));
  assert.ok(!samePlace(g("google:1", "MUD"), o("osm:n1", "MUD", 46.78)), "a branch 1 km away");
  assert.ok(!samePlace(g("google:1", "Cafe Zama"), o("osm:n1", null)), "an unnamed place's stand-in label is not its name");
});
