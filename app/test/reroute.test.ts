import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Item, PlanResponse } from '../src/api/types.ts';
import { lostStops, rerouteRequest } from '../src/walk/reroute.ts';

const stop = (itemId: string, placeId: string) => ({ itemId, placeId, name: placeId, lat: 1, lng: 2, source: 'osm', rating: null, address: null });
const plan = { destination: { name: 'End', lat: 3, lng: 4 }, stops: [stop('i1', 'a'), stop('i1', 'b'), stop('i2', 'c')] } as unknown as PlanResponse;
const items = [{ id: 'i1', count: 2, required: false }, { id: 'i2', count: 1, required: true }, { id: 'i3', count: 1, required: true }] as Item[];

test('only the stops still to come are planned again, at the same places', () => {
  const r = rerouteRequest({ plan, remaining: [1, 2], items, street: [], from: { lat: 5, lng: 6 }, minutesLeft: 12.4 });
  assert.deepEqual(r.items.map((i) => [i.id, i.count, i.required]), [['i1', 1, true], ['i2', 1, true]]);
  assert.deepEqual(r.places!.map((p) => p.placeId), ['b', 'c']);
  assert.deepEqual(r.destination, { lat: 3, lng: 4, label: 'End' });
  assert.equal(r.budgetMinutes, 12);
});

test('no time left is not "no limit"', () => {
  const at = (minutesLeft: number | null) => rerouteRequest({ plan, remaining: [], items, street: [], from: { lat: 5, lng: 6 }, minutesLeft }).budgetMinutes;
  assert.equal(at(-5), 1);
  assert.equal(at(null), null);
});

test('stops the new route leaves out are named', () => {
  assert.deepEqual(lostStops(plan, [1, 2], { stops: [stop('i2', 'c')] } as unknown as PlanResponse), ['b']);
});
