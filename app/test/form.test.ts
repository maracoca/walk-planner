import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EMPTY_FORM, formBudget, formOrigin, withLocation } from '../src/form.ts';

const here = { lat: 46.77, lng: 23.59 };

test('what was typed while the location was being found is kept', () => {
  const now = { ...EMPTY_FORM, destination: 'Parcul Central', budget: '90', request: 'a coffee' };
  assert.deepEqual(withLocation(now, '', here), { ...now, originCoords: here });
});

test('the location replaces a start typed before asking for it', () => {
  const f = withLocation({ ...EMPTY_FORM, origin: 'Gara' }, 'Gara', here);
  assert.equal(f.origin, '');
  assert.deepEqual(formOrigin(f), { ...here, label: 'My location' });
});

test('a start typed while waiting wins over the location', () => {
  const now = { ...EMPTY_FORM, origin: 'Gara Cluj' };
  assert.equal(withLocation(now, '', here), now);
  assert.deepEqual(formOrigin(now), { text: 'Gara Cluj' });
});

test('the time budget is empty, a whole number of minutes, or invalid', () => {
  assert.equal(formBudget(EMPTY_FORM), null);
  assert.equal(formBudget({ ...EMPTY_FORM, budget: ' 90 ' }), 90);
  assert.ok(Number.isNaN(formBudget({ ...EMPTY_FORM, budget: '0' })));
});
