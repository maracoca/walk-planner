import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { PlanResponse, StreetRoute } from '../src/api/types.ts';
import { costText, placeAt, streetRoutesRequest, toggleWish, withRoute } from '../src/streetRoutes.ts';

const plan = {
  departAt: '2026-12-27T10:00:00.000Z',
  streetStrength: 0.7,
  origin: { name: 'A', lat: 1, lng: 1 },
  destination: { name: 'B', lat: 2, lng: 2 },
  stops: [{ placeId: 'p', lat: 1.5, lng: 1.5, stayMinutes: 10, arriveMinute: 5 }],
  legs: [],
  totals: { walkMinutes: 20, stayMinutes: 10, totalMinutes: 30, budgetMinutes: 31, withinBudget: true },
  questions: { rules: { maxPerWalk: 3 }, streets: [{ wayId: 1 }] },
} as unknown as PlanResponse;
const route = (walkMinutes: number, meters: number) =>
  ({ strength: 0.5, meters, legs: [{ points: [], meters, minutes: walkMinutes }], walkMinutes, totalMinutes: walkMinutes + 10, arriveMinutes: [8], coverage: [], questions: [{ wayId: 2 }] }) as unknown as StreetRoute;

test('the request has the start, the stops with their stays, and the end', () => {
  const r = streetRoutesRequest(plan, [], false, 0.7);
  assert.deepEqual(r.points.map((p) => [p.lat, p.stayMinutes, p.placeId]), [[1, 0, null], [1.5, 10, 'p'], [2, 0, null]]);
  assert.equal(r.budgetMinutes, 31);
});

test('another route changes times and questions, not the stops', () => {
  const next = withRoute(plan, route(22, 1800));
  assert.equal(next.stops[0].placeId, 'p');
  assert.equal(next.stops[0].arriveMinute, 8);
  assert.equal(next.totals.totalMinutes, 32);
  assert.equal(next.totals.withinBudget, false);
  assert.equal(next.streetStrength, 0.5);
  assert.deepEqual(next.questions!.streets.map((q) => q.wayId), [2]);
  assert.equal(next.questions!.rules.maxPerWalk, 3);
});

test('wishes go on and off; stairs are a must', () => {
  const on = toggleWish([], { id: 'no_steps', label: 'No stairs' });
  assert.equal(on[0].mode, 'require');
  assert.deepEqual(toggleWish(on, { id: 'no_steps', label: 'No stairs' }), []);
  assert.equal(toggleWish(on, { id: 'lit', label: 'Lit' })[1].mode, 'prefer');
});

test('what a route costs', () => {
  const routes = [route(20, 1600), route(20, 1640), route(23, 1900)];
  assert.deepEqual(routes.map((_, i) => costText(routes, i)), ['Fastest', '+40 m', '+3 min']);
});

test('the finger picks the nearest place', () => {
  assert.deepEqual([-10, 0, 49, 51, 149, 151, 900].map((x) => placeAt(x, 200, 3)), [0, 0, 0, 1, 1, 2, 2]);
  assert.equal(placeAt(50, 200, 1), 0);
});
