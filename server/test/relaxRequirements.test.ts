import { test } from "node:test";
import assert from "node:assert/strict";
import { buildStreetGraph } from "../src/data/cityStore.js";
import { haversineMeters } from "../src/data/geo.js";
import { relaxUntilConnected } from "../src/routing/router.js";
import { streetProperty } from "../src/routing/streetProperties.js";
import type { StreetPreference } from "../src/types.js";

const req = (property: StreetPreference["property"]): StreetPreference => ({ property, label: streetProperty(property)!.label, mode: "require" });

// A line of 4 nodes: a paved street, then steps, then a gravel path. The only walk from 0 to 3 uses all three.
const d = 0.0009;
function line() {
  const lat = Float64Array.from([0, 1, 2, 3].map((i) => 46.5 + i * d));
  const lng = new Float64Array(4).fill(23.5);
  const pairs = [[0, 1], [1, 2], [2, 3]];
  return buildStreetGraph({
    lat,
    lng,
    edgeA: Int32Array.from(pairs, (p) => p[0]),
    edgeB: Int32Array.from(pairs, (p) => p[1]),
    edgeLength: Float32Array.from(pairs, ([a, b]) => haversineMeters(lat[a], lng[a], lat[b], lng[b])),
    edgeTagSet: Int32Array.from([0, 1, 2]),
    edgeWayId: Float64Array.from([1, 2, 3]),
    tagSets: [
      { highway: "residential", surface: "asphalt" },
      { highway: "steps", surface: "asphalt" },
      { highway: "path", surface: "gravel" },
    ],
  });
}

test("requirements that still allow a walk are kept", () => {
  const prefs = [req("no_steps")];
  const r = relaxUntilConnected(line(), prefs, 0, 1);
  assert.deepEqual(r.relaxed, []);
  assert.deepEqual(r.prefs, prefs);
});

test("requirements that block every walk become preferences", () => {
  const prefs = [
    req("paved"),
    req("no_steps"),
  ];
  const r = relaxUntilConnected(line(), prefs, 0, 3);
  assert.deepEqual(r.relaxed.sort(), ["no_steps", "paved"]);
  assert.ok(r.prefs.every((p) => p.mode === "prefer"));
});

test("only the requirement in the way is loosened", () => {
  const prefs = [
    req("paved"),
    req("no_steps"),
  ];
  // From 0 to 2 only the steps are in the way; the paved requirement stays.
  const r = relaxUntilConnected(line(), prefs, 0, 2);
  assert.deepEqual(r.relaxed, ["no_steps"]);
  assert.equal(r.prefs.find((p) => p.property === "paved")!.mode, "require");
});
