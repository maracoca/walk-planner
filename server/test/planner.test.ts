import { test } from "node:test";
import assert from "node:assert/strict";
import { plan, type PlanInput, type PlanItem } from "../src/planning/planner.js";

/** Points on a line; walking minutes = distance. 0 = start (x=0), 1 = end (x=10). */
function lineMatrix(xs: number[]): number[][] {
  return xs.map((a) => xs.map((b) => Math.abs(a - b)));
}

const item = (over: Partial<PlanItem> = {}): PlanItem => ({
  required: true,
  order: null,
  count: 1,
  stay: { preferred: 10, min: 10 },
  ...over,
});

test("picks the place that adds the least walking", () => {
  // points: start 0, end 10, cafe A at 5 (on the way), cafe B at 20 (behind the end)
  const input: PlanInput = {
    items: [item()],
    candidates: [[{ point: 2, rating: null }, { point: 3, rating: null }]],
    minutes: lineMatrix([0, 10, 5, 20]),
    budgetMinutes: null,
  };
  const r = plan(input);
  assert.equal(r.stops.length, 1);
  assert.equal(r.stops[0].point, 2);
  assert.equal(r.walkMinutes, 10);
  assert.equal(r.totalMinutes, 20);
});

test("respects the requested order even when it costs more walking", () => {
  // museum at 8, coffee at 2; the user wants museum first, then coffee.
  const input: PlanInput = {
    items: [item({ order: 1 }), item({ order: 2 })],
    candidates: [[{ point: 2, rating: null }], [{ point: 3, rating: null }]],
    minutes: lineMatrix([0, 10, 8, 2]),
    budgetMinutes: null,
  };
  const r = plan(input);
  assert.deepEqual(r.stops.map((s) => s.itemIndex), [0, 1]);
  assert.equal(r.walkMinutes, 8 + 6 + 8);
});

test("drops an optional stop whose detour is too long", () => {
  const input: PlanInput = {
    items: [item({ required: false, stay: { preferred: 5, min: 5 } })],
    candidates: [[{ point: 2, rating: null }]],
    minutes: lineMatrix([0, 10, -4]), // 8 extra minutes there and back
    budgetMinutes: null,
  };
  const r = plan(input);
  assert.equal(r.stops.length, 0);
  assert.equal(r.missing[0].reason, "optional_too_far");
});

test("shortens a flexible stay to fit the budget, never below its minimum", () => {
  const input: PlanInput = {
    items: [item({ stay: { preferred: 60, min: 30 } })],
    candidates: [[{ point: 2, rating: null }]],
    minutes: lineMatrix([0, 10, 5]),
    budgetMinutes: 55,
  };
  const r = plan(input);
  assert.equal(r.stops[0].stayMinutes, 45);
  assert.equal(r.totalMinutes, 55);
  assert.equal(r.staysShortened, true);
});

test("keeps required stops ahead of optional ones when time is short", () => {
  const input: PlanInput = {
    items: [item({ stay: { preferred: 20, min: 20 } }), item({ required: false, stay: { preferred: 20, min: 20 } })],
    candidates: [[{ point: 2, rating: null }], [{ point: 3, rating: null }]],
    minutes: lineMatrix([0, 10, 4, 6]),
    budgetMinutes: 35,
  };
  const r = plan(input);
  assert.deepEqual(r.stops.map((s) => s.itemIndex), [0]);
  assert.equal(r.missing[0].itemIndex, 1);
  assert.equal(r.missing[0].reason, "over_budget");
});

test("uses different places for an item asked twice", () => {
  const input: PlanInput = {
    items: [item({ count: 2, stay: { preferred: 5, min: 5 } })],
    candidates: [[{ point: 2, rating: null }, { point: 3, rating: null }, { point: 4, rating: null }]],
    minutes: lineMatrix([0, 10, 3, 6, 30]),
    budgetMinutes: null,
  };
  const r = plan(input);
  assert.deepEqual(r.stops.map((s) => s.point).sort(), [2, 3]);
});

test("skips a place that is closed when we would arrive", () => {
  const input: PlanInput = {
    items: [item()],
    candidates: [[
      { point: 2, rating: null, isOpen: () => false },
      { point: 3, rating: null },
    ]],
    minutes: lineMatrix([0, 10, 5, 7]),
    budgetMinutes: null,
  };
  const r = plan(input);
  assert.equal(r.stops[0].point, 3);
});

test("reports when nothing was found", () => {
  const r = plan({ items: [item()], candidates: [[]], minutes: lineMatrix([0, 10]), budgetMinutes: null });
  assert.equal(r.missing[0].reason, "no_candidates");
  assert.equal(r.walkMinutes, 10);
});

test("asking for two of something is not reported as a cut request", () => {
  const r = plan({
    items: [item({ count: 2, stay: { preferred: 5, min: 5 } })],
    candidates: [[{ point: 2, rating: null }, { point: 3, rating: null }]],
    minutes: lineMatrix([0, 10, 3, 6]),
    budgetMinutes: null,
  });
  assert.equal(r.truncated, false);
});

test("a confirmed wish counts as a few minutes closer, not as a must", () => {
  // Start 0, end 10. Unknown fit at 12 (2 min detour each way = 4 extra), confirmed fit at 14 (8 extra).
  const at = (x: number) => lineMatrix([0, 10, 12, x]);
  const cands = [{ point: 2, rating: null }, { point: 3, rating: null, bonusMinutes: 5 }];
  // 4 minutes farther than the unknown one (8 vs 4 extra): within the 5-minute bonus, the confirmed place wins.
  assert.equal(plan({ items: [item()], candidates: [cands], minutes: at(14), budgetMinutes: null }).stops[0].point, 3);
  // 16 minutes extra: far beyond the bonus, the closer place of unknown fit wins.
  assert.equal(plan({ items: [item()], candidates: [cands], minutes: at(20), budgetMinutes: null }).stops[0].point, 2);
});

test("a stay is lengthened only while the place stays open", () => {
  // The church closes at minute 20; we arrive at minute 5, so at most 15 minutes there (preferred 30).
  const input: PlanInput = {
    items: [item({ stay: { preferred: 30, min: 10 } })],
    candidates: [[{ point: 2, rating: null, isOpen: (arrive, stay) => arrive + stay <= 20 }]],
    minutes: lineMatrix([0, 10, 5]),
    budgetMinutes: null,
  };
  const r = plan(input);
  assert.equal(r.stops[0].stayMinutes, 15);
});

test("a longer stay does not make a later stop arrive after it closes", () => {
  // First a park (always open), then a shop at x=5 that closes at minute 25 and needs 10 minutes.
  const input: PlanInput = {
    items: [item({ order: 1, stay: { preferred: 40, min: 10 } }), item({ order: 2 })],
    candidates: [[{ point: 2, rating: null }], [{ point: 3, rating: null, isOpen: (arrive, stay) => arrive + stay <= 25 }]],
    minutes: lineMatrix([0, 10, 2, 5]),
    budgetMinutes: null,
  };
  const r = plan(input);
  // Park from 2, shop from 2 + park stay + 3, shop must end by 25: park stay at most 10.
  assert.equal(r.stops[0].stayMinutes, 10);
  assert.equal(r.stops[1].stayMinutes, 10);
});

test("an optional stop may not make the rest of the walk longer than its allowed detour (E40)", () => {
  // Points: 0 start, 1 end, 2 wine shop A (on the way), 3 wine shop B (far, next to the cheese shop), 4 cheese shop.
  // Wine shop A alone: 30 minutes. Cheese shop next to B: only a 4-minute detour from B, but B > cheese is 37 or more.
  const pairs: Record<string, number> = { "0-1": 30, "0-2": 15, "0-3": 25, "0-4": 20, "1-2": 15, "1-3": 14, "1-4": 15, "2-3": 10, "2-4": 10, "3-4": 3 };
  const minutes = Array.from({ length: 5 }, (_, a) => Array.from({ length: 5 }, (_, b) => (a === b ? 0 : pairs[`${Math.min(a, b)}-${Math.max(a, b)}`])));
  const input: PlanInput = {
    items: [item({ stay: { preferred: 5, min: 5 } }), item({ required: false, stay: { preferred: 5, min: 5 } })],
    candidates: [[{ point: 2, rating: null }, { point: 3, rating: null }], [{ point: 4, rating: null }]],
    minutes,
    budgetMinutes: null,
  };
  const r = plan(input);
  assert.deepEqual(r.stops.map((s) => s.point), [2]);
  assert.equal(r.walkMinutes, 30);
  assert.equal(r.optionalBaseWalk, 30);
  assert.equal(r.missing[0].reason, "optional_too_far");
});

test("with more time a better-rated place is worth a longer detour; with little time the closer one wins (E41)", () => {
  // Start 0, end 10; cafe A at 5 (on the way, 4.0) and cafe B at 14 (8 minutes more walking, 4.6).
  const input = (budgetMinutes: number): PlanInput => ({
    items: [item()],
    candidates: [[{ point: 2, rating: 4.0 }, { point: 3, rating: 4.6 }]],
    minutes: lineMatrix([0, 10, 5, 14]),
    budgetMinutes,
  });
  const tight = plan(input(30)); // 20 minutes for walking: a star is worth 6 minutes, 0.6 star = 3.6 < 8
  assert.equal(tight.stops[0].point, 2);
  assert.ok(Math.abs(tight.minutesPerStar - 0.3 * 20) < 1e-9);
  const relaxed = plan(input(90)); // 80 minutes for walking: a star is worth 24 minutes, 0.6 star = 14.4 > 8
  assert.equal(relaxed.stops[0].point, 3);
});

test("an optional stop may use a share of the time left after the required ones (E42)", () => {
  // Start 0, end 10: the walk alone takes 10 minutes. A kiosk behind the start (-3) adds 6 minutes of walking.
  const input = (budgetMinutes: number): PlanInput => ({
    items: [item({ required: false, stay: { preferred: 5, min: 5 } })],
    candidates: [[{ point: 2, rating: null }]],
    minutes: lineMatrix([0, 10, -3]),
    budgetMinutes,
  });
  const roomy = plan(input(40)); // 30 minutes left: a fifth is 6, the kiosk fits
  assert.equal(roomy.stops.length, 1);
  assert.equal(roomy.optionalAllowanceMinutes, 6);
  const tight = plan(input(22)); // 12 minutes left: a fifth is 2.4, the kiosk is too far (though it would fit: 21 minutes)
  assert.equal(tight.stops.length, 0);
  assert.equal(tight.missing[0].reason, "optional_too_far");
});
