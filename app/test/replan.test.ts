import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { PlanRequest, PlanResponse } from '../src/api/types.ts';
import { otherPlaces, withStop } from '../src/replan.ts';

const request = { origin: { text: 'A' }, destination: { text: 'B' }, budgetMinutes: 60, items: [], street: [] } as PlanRequest;
const plan = (...ids: string[]) =>
  ({ departAt: '2026-12-26T10:00:00.000Z', stops: ids.map((placeId, i) => ({ itemId: `i${i + 1}`, placeId })) }) as unknown as PlanResponse;

test('other places: everything shown so far is avoided, for the same moment', () => {
  const second = otherPlaces(request, plan('a', 'b'));
  assert.deepEqual(second.avoid, ['a', 'b']);
  assert.equal(second.departAt, '2026-12-26T10:00:00.000Z');
  assert.deepEqual(otherPlaces(second, plan('c', 'b')).avoid, ['a', 'b', 'c']);
});

test('changing a stop keeps the others, and other places forgets the picks', () => {
  const changed = withStop(request, plan('a', 'b'), 1, 'x');
  assert.deepEqual(changed.choose, [{ itemId: 'i1', placeId: 'a' }, { itemId: 'i2', placeId: 'x' }]);
  assert.deepEqual(otherPlaces(changed, plan('a', 'x')).choose, []);
});
