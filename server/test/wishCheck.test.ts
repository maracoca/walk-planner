import { test } from "node:test";
import assert from "node:assert/strict";
import { askedFor, describe } from "../src/places/wishCheck.js";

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

test("the wish check hears the wish as well as the person's words", () => {
  assert.equal(askedFor("grocery store", "Profi"), 'The person asked for: "grocery store"\nTheir wish: "Profi"');
  assert.equal(askedFor("a quiet cafe", "  "), 'The person asked for: "a quiet cafe"');
});
