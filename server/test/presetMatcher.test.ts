import { test } from "node:test";
import assert from "node:assert/strict";
import { PresetMatcher } from "../src/data/presetMatcher.js";

const matcher = PresetMatcher.fromSchema();

test("places with the older school tags count as today's kind of place", () => {
  for (const kind of ["kindergarten", "school", "university", "college", "language_school", "driving_school"]) {
    const p = matcher.match({ amenity: kind, name: "x" }, ["point"]);
    assert.equal(p?.searchable, false, kind);
    assert.equal(p?.current?.id, `education/${kind}`);
    assert.deepEqual(p?.current?.tags, { education: kind });
  }
});

test("an older tag that could be several kinds, or a kind that is simply hidden, is left alone", () => {
  assert.equal(matcher.match({ highway: "bus_stop" }, ["point"])?.current, undefined);
  assert.equal(matcher.match({ amenity: "cafe" }, ["point"])?.current, undefined);
});
