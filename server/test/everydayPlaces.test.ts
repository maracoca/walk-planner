import { test } from "node:test";
import assert from "node:assert/strict";
import { EVERYDAY_PLACES } from "../src/data/everydayPlaces.js";
import { LostPlaces } from "../src/data/lostPlaces.js";
import { PresetMatcher } from "../src/data/presetMatcher.js";
import { osmEntries } from "../src/understand/vocabulary.js";

const matcher = PresetMatcher.fromSchema();

test("every everyday place, as mappers tag it, is kept under a kind the app can search for", () => {
  const kinds = new Map(osmEntries().map((e) => [e.id, e.tags]));
  for (const { what, tags } of EVERYDAY_PLACES) {
    const matched = matcher.match(tags, ["point"]);
    const kind = matched && matcher.current(matched, tags);
    assert.ok(kind, `${what}: no searchable kind (matched ${matched?.id})`);
    assert.ok(kinds.has(kind.id), `${what}: ${kind.id} is not among the kinds the app can choose`);
  }
});

test("stops and stations go to the right means of transport", () => {
  const kind = (tags: Record<string, string>) => matcher.current(matcher.match(tags, ["point"])!, tags)?.id;
  assert.equal(kind({ railway: "station" }), "public_transport/station_train");
  assert.equal(kind({ railway: "station", station: "subway" }), "public_transport/station_subway");
  assert.equal(kind({ public_transport: "platform", name: "Giordano Bruno Vest" }), "public_transport/platform/bus_point");
  assert.equal(kind({ public_transport: "platform", railway: "platform" }), "public_transport/platform/tram_point");
  assert.equal(kind({ public_transport: "platform", tram: "yes" }), "public_transport/platform/tram_point");
});

test("the lost-places list counts places, not rails and trees", () => {
  const lost = new LostPlaces();
  lost.add({ amenity: "kindergarten", name: "A" }, "hidden");
  lost.add({ amenity: "kindergarten" }, "hidden");
  lost.add({ natural: "tree" }, "hidden");
  lost.add({ railway: "rail" }, "line-only");
  lost.add({ highway: "residential" }, "line-only");
  assert.deepEqual(lost.list(), [{ tag: "amenity=kindergarten", why: "hidden", count: 2, named: 1, example: "A" }]);
});
