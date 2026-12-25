import { test } from "node:test";
import assert from "node:assert/strict";
import { PARAMS } from "../src/params.js";
import { parsePlanRequest } from "../src/planning/planRequest.js";
import { UserError } from "../src/planning/planWalk.js";

const item = (over: Record<string, unknown> = {}) => ({
  id: "i1", phrase: "a coffee", label: "Cafe", search: ["cafe"], details: "",
  osm: [{ presetId: "amenity/cafe", name: "Cafe", tags: { amenity: "cafe" } }], googleTypes: ["cafe"],
  required: true, order: null, count: 1, pace: "normal", stayMinutes: 15, stayFixed: false, ...over,
});
const body = (over: Record<string, unknown> = {}) => ({
  origin: { text: "Gara" }, destination: { lat: 46.77, lng: 23.59, label: "Park" }, budgetMinutes: 60,
  items: [item()], street: [{ property: "lit", label: "x", mode: "prefer" }], ...over,
});
const refused = (b: unknown, says: RegExp) => assert.throws(() => parsePlanRequest(b), (e) => e instanceof UserError && says.test(e.message));

test("a normal request passes unchanged", () => {
  const r = parsePlanRequest(body());
  assert.deepEqual(r.items, [item()]);
  assert.deepEqual(r.origin, { text: "Gara" });
  assert.deepEqual(r.destination, { lat: 46.77, lng: 23.59, label: "Park" });
  assert.deepEqual(r.street, [{ property: "lit", label: "Lit streets", mode: "prefer" }]);
  assert.equal(r.budgetMinutes, 60);
});

test("no budget, no street wishes, no items and a stay of 0 minutes are fine", () => {
  const r = parsePlanRequest(body({ budgetMinutes: null, street: undefined, items: [] }));
  assert.equal(r.budgetMinutes, null);
  assert.deepEqual(r.items, []);
  assert.equal(parsePlanRequest(body({ items: [item({ stayMinutes: 0 })] })).items[0].stayMinutes, 0);
});

test("a stay that is missing, negative, too long or not a number is refused", () => {
  for (const stayMinutes of [undefined, null, "15", NaN, -500, PARAMS.maxBudgetMinutes.value + 1]) {
    refused(body({ items: [item({ stayMinutes })] }), /Item 1: stayMinutes/);
  }
});

test("other broken item fields are refused", () => {
  refused(body({ items: ["coffee"] }), /Item 1 is not valid/);
  refused(body({ items: [item({ details: undefined })] }), /details/);
  refused(body({ items: [item({ count: 0 })] }), /count/);
  refused(body({ items: [item({ order: "first" })] }), /order/);
  refused(body({ items: [item({ pace: "slow" })] }), /pace/);
  refused(body({ items: [item({ osm: [{ presetId: "x", name: "x", tags: {} }] })] }), /kind of place/);
  refused(body({ items: {} }), /list/);
});

test("the number of items and of paid searches is limited", () => {
  const many = (n: number, over = {}) => Array.from({ length: n }, () => item(over));
  assert.equal(parsePlanRequest(body({ items: many(PARAMS.maxItemsPerRequest.value) })).items.length, PARAMS.maxItemsPerRequest.value);
  refused(body({ items: many(PARAMS.maxItemsPerRequest.value + 1) }), /at most/);
  const types = Array.from({ length: PARAMS.maxKindsPerItem.value + 1 }, (_, i) => `type_${i}`);
  refused(body({ items: [item({ googleTypes: types })] }), /googleTypes/);
  assert.equal(parsePlanRequest(body({ items: [item({ count: 99 })] })).items[0].count, PARAMS.maxCountPerItem.value);
});

test("start, end, budget and street wishes are checked", () => {
  refused(undefined, /not valid/);
  refused(body({ origin: undefined }), /start is required/);
  refused(body({ destination: { lat: 460, lng: 23 } }), /end has no valid coordinates/);
  refused(body({ origin: { text: "x".repeat(PARAMS.maxPlaceTextChars.value + 1) } }), /start must be at most/);
  refused(body({ budgetMinutes: "60" }), /budgetMinutes/);
  refused(body({ street: [{ property: "shady", mode: "prefer" }] }), /Unknown street preference/);
  refused(body({ street: [{ property: "lit", mode: "maybe" }] }), /mode/);
});

test("the choices for a second plan are optional and checked", () => {
  assert.equal(parsePlanRequest(body()).choices, undefined);
  assert.deepEqual(parsePlanRequest(body({ avoid: ["osm:n1"] })).choices, { avoid: ["osm:n1"], choose: [] });
  refused(body({ avoid: "osm:n1" }), /avoid must be a list/);
  refused(body({ choose: [{ itemId: "i1" }] }), /placeId/);
});
