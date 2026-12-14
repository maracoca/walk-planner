import { test } from "node:test";
import assert from "node:assert/strict";
import { search, type VocabEntry } from "../src/understand/vocabulary.js";

const entry = (id: string, words: string[]): VocabEntry => ({ id, name: words[0], words, tags: {} });
const unit = (x: number, y: number) => {
  const n = Math.hypot(x, y);
  return Float32Array.from([x / n, y / n]);
};

test("an entry scores as its closest word, not as all its words together", () => {
  // Shop has the exact word ("store"); Warehouse is near it but not equal.
  const entries = [entry("building/warehouse", ["Warehouse"]), entry("shop", ["Shop", "retailer", "store"])];
  const index = { entries, vectors: [unit(1, 0.6), unit(0, 1), unit(0.3, 1), unit(1, 0)], owner: [0, 1, 1, 1] };
  const [first, second] = search(index, unit(1, 0), 2);
  assert.equal(first.entry.id, "shop");
  assert.ok(Math.abs(first.score - 1) < 1e-6);
  assert.equal(second.entry.id, "building/warehouse");
});

test("building types are not kinds of place a person can ask for", async () => {
  const { osmEntries, isBuildingType } = await import("../src/understand/vocabulary.js");
  const ids = osmEntries().map((e) => e.id);
  assert.ok(!ids.some((id) => isBuildingType(id)));
  assert.ok(!ids.includes("building/church") && !ids.includes("building/warehouse") && !ids.includes("building"));
  assert.ok(ids.includes("historic/building"), "a historic building is a sight");
  assert.ok(ids.includes("amenity/place_of_worship/christian"));
});

test("each kind is also known by its OSM tag name", async () => {
  const { osmEntries, tagWord } = await import("../src/understand/vocabulary.js");
  assert.deepEqual(tagWord("amenity/hospital", { amenity: "hospital" }), ["hospital"]);
  assert.deepEqual(tagWord("amenity/fast_food", { amenity: "fast_food" }), ["fast food"]);
  assert.deepEqual(tagWord("healthcare", { healthcare: "*" }), []);
  assert.deepEqual(tagWord("amenity/place_of_worship", { amenity: "place_of_worship" }), ["place of worship"]);
  assert.deepEqual(tagWord("amenity/doctors/neurology", { amenity: "doctors", "healthcare:speciality": "neurology" }), [], "sub-kinds keep their own names");
  const hospital = osmEntries().find((e) => e.id === "amenity/hospital")!;
  assert.ok(hospital.words.includes("hospital"));
});
