import { test } from "node:test";
import assert from "node:assert/strict";
import { describe } from "../src/places/wishCheck.js";

test("the wish check sees Google's yes/no facts in plain words", () => {
  const line = describe(
    {
      id: "g1",
      name: "Casa Veche",
      googleTypes: ["restaurant"],
      summary: null,
      googleFacts: { outdoorSeating: true, allowsDogs: false },
      osmTags: { amenity: "restaurant", outdoor_seating: "yes", "addr:street": "X" },
    },
    3,
  );
  assert.equal(
    line,
    "3. Casa Veche | Google types: restaurant | Google facts: outdoor seating: yes, allows dogs: no | OSM tags: amenity=restaurant, outdoor_seating=yes",
  );
});

test("places without Google facts are described as before", () => {
  const line = describe({ id: "o1", name: "Bistro", googleTypes: [], summary: "Cosy bistro", googleFacts: null, osmTags: null }, 1);
  assert.equal(line, "1. Bistro | Description: Cosy bistro");
});
