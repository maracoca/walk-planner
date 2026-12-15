import { test } from "node:test";
import assert from "node:assert/strict";
import { answers, csvField, maxspeedKmh, otherTagCount, poiKind, sidewalkApplies } from "../src/data/streetFeatures.js";

test("answers follow the router's rules", () => {
  assert.deepEqual(answers({ highway: "residential", lit: "yes", surface: "asphalt", sidewalk: "both" }), { lit: 1, paved: 1, sidewalk: 1 });
  assert.deepEqual(answers({ highway: "residential", lit: "no", surface: "gravel", sidewalk: "no" }), { lit: 0, paved: 0, sidewalk: 0 });
  assert.deepEqual(answers({ highway: "residential" }), { lit: null, paved: null, sidewalk: null });
  // A rough paved street is bad, like in the router.
  assert.equal(answers({ highway: "residential", surface: "asphalt", smoothness: "bad" }).paved, 0);
});

test("sidewalks are only a question on roads", () => {
  assert.equal(sidewalkApplies({ highway: "residential" }), true);
  assert.equal(sidewalkApplies({ highway: "footway" }), false);
  assert.equal(sidewalkApplies({ highway: "living_street" }), false);
  // A footway is never given sidewalk=1 just for being car-free.
  assert.equal(answers({ highway: "footway", footway: "sidewalk" }).sidewalk, null);
  assert.equal(answers({ highway: "pedestrian" }).sidewalk, null);
});

test("a sidewalk drawn as its own way counts as a sidewalk", () => {
  assert.equal(answers({ highway: "residential", sidewalk: "separate" }).sidewalk, 1);
  assert.equal(answers({ highway: "primary", "sidewalk:both": "separate" }).sidewalk, 1);
  assert.equal(answers({ highway: "secondary", "sidewalk:left": "separate", "sidewalk:right": "no" }).sidewalk, 1);
  assert.equal(answers({ highway: "residential", sidewalk: "none" }).sidewalk, 0);
});

test("speed limits", () => {
  assert.equal(maxspeedKmh("50"), 50);
  assert.equal(maxspeedKmh("30 mph"), 48);
  assert.equal(maxspeedKmh("RO:urban"), null);
  assert.equal(maxspeedKmh(undefined), null);
});

test("answer tags are not counted as features", () => {
  assert.equal(otherTagCount({ highway: "residential", name: "X", lit: "yes", surface: "asphalt", "sidewalk:left": "yes" }), 2);
});

test("csv fields", () => {
  assert.equal(csvField(null), "");
  assert.equal(csvField(true), "1");
  assert.equal(csvField('a,"b"'), '"a,""b"""');
});

test("points of interest", () => {
  assert.equal(poiKind({ highway: "street_lamp" }), "lamp");
  assert.equal(poiKind({ highway: "bus_stop" }), "stop");
  assert.equal(poiKind({ shop: "bakery" }), "shop");
  assert.equal(poiKind({ amenity: "cafe" }), "food");
  assert.equal(poiKind({ amenity: "bench" }), null);
});
