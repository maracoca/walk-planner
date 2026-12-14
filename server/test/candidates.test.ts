import { test } from "node:test";
import assert from "node:assert/strict";
import { broaderOsmKinds, canFit, googleText, typeNamesWhatWasAsked } from "../src/places/candidates.js";
import type { Item } from "../src/types.js";
import type { GooglePlace } from "../src/places/google.js";
import { metersPerMinute } from "../src/params.js";

// Start and end 1 km apart on a meridian; a place halfway between them.
const deg = (m: number) => m / 111_195;
const origin = { lat: 46.77, lng: 23.59 };
const dest = { lat: 46.77 + deg(1000), lng: 23.59 };
const mid = { lat: 46.77 + deg(500), lng: 23.59 };
// Monday 2026-11-23, 10:00 local time in Cluj (UTC+2).
const start = Date.parse("2026-11-23T10:00:00+02:00");

function place(open: [number, number], close: [number, number]): GooglePlace {
  // Open every day of the week between the given hours.
  const periods = Array.from({ length: 7 }, (_, day) => ({
    open: { day, hour: open[0], minute: open[1] },
    close: { day, hour: close[0], minute: close[1] },
  }));
  return { id: "g", name: "P", ...mid, rating: 4.5, ratingCount: 100, address: null, types: [], periods, utcOffsetMinutes: 120, summary: null, facts: null };
}

const walkMinutes = 1000 / metersPerMinute(); // start → place → end in a straight line

test("too far: the walk to it and on to the end plus the shortest stay exceed the budget", () => {
  assert.equal(canFit(mid, null, origin, dest, Math.floor(walkMinutes + 30) - 1, 30, start), "too_far");
  assert.equal(canFit(mid, null, origin, dest, Math.ceil(walkMinutes + 30), 30, start), "ok");
});

test("without a budget nothing is too far", () => {
  assert.equal(canFit({ lat: 47.5, lng: 24.5 }, null, origin, dest, null, 30, start), "ok");
});

test("closed: not open for the stay at any time the walk could arrive", () => {
  // Opens at 15:00; with a 2-hour budget the walk is over by 12:00.
  assert.equal(canFit(mid, place([15, 0], [22, 0]), origin, dest, 120, 30, start), "closed");
  // Without a budget, arriving later in the day is possible.
  assert.equal(canFit(mid, place([15, 0], [22, 0]), origin, dest, null, 30, start), "ok");
});

test("open at some possible arrival time is enough, even if not on the direct way", () => {
  // Opens at 11:00: arriving directly (~6 min after 10:00) it is closed, but a plan may arrive later.
  assert.equal(canFit(mid, place([11, 0], [12, 0]), origin, dest, 120, 30, start), "ok");
  // Closes at 10:20: a 30-minute stay no longer fits after the shortest arrival.
  assert.equal(canFit(mid, place([8, 0], [10, 20]), origin, dest, 120, 30, start), "closed");
});

test("places without hours or OSM-only places are kept", () => {
  const noHours = { ...place([8, 0], [9, 0]), periods: null };
  assert.equal(canFit(mid, noHours, origin, dest, 120, 30, start), "ok");
  assert.equal(canFit(mid, null, origin, dest, 120, 30, start), "ok");
});

const askFor = (search: string[], details = ""): Item => ({
  id: "i1", phrase: search[0], label: search[0], search, details, osm: [], googleTypes: [],
  required: true, order: null, count: 1, pace: "normal", stayMinutes: 30, stayFixed: false,
});

test("a Google type named like the request needs no check; a differently named one may be broader", () => {
  assert.equal(typeNamesWhatWasAsked(askFor(["cafe", "coffee shop"]), "cafe"), true);
  assert.equal(typeNamesWhatWasAsked(askFor(["church"]), "church"), true);
  assert.equal(typeNamesWhatWasAsked(askFor(["tourist attraction"]), "tourist_attraction"), true);
  assert.equal(typeNamesWhatWasAsked(askFor(["football pitch"]), "athletic_field"), false);
});

test("Google search text: the person's phrase when it names the type, else the type name, after the wish", () => {
  assert.equal(googleText(askFor(["cafe", "coffee shop"], "quiet"), "cafe"), "quiet cafe");
  assert.equal(googleText(askFor(["football pitch"]), "athletic_field"), "athletic field");
});

test("an OSM kind contained in a more specific kind of the same item is broader", () => {
  const item: Item = { ...askFor(["football pitch"]), osm: [
    { presetId: "leisure/pitch/soccer", name: "Soccer Field", tags: { leisure: "pitch", sport: "soccer" } },
    { presetId: "leisure/pitch", name: "Sport Pitch", tags: { leisure: "pitch" } },
  ] };
  assert.deepEqual([...broaderOsmKinds(item)], [1]);
  // Two unrelated kinds: neither is broader.
  const cafe: Item = { ...askFor(["cafe"]), osm: [
    { presetId: "amenity/cafe", name: "Cafe", tags: { amenity: "cafe" } },
    { presetId: "shop/coffee", name: "Coffee Store", tags: { shop: "coffee" } },
  ] };
  assert.equal(broaderOsmKinds(cafe).size, 0);
});

test("any shop is broader than supermarket, though both have one tag", () => {
  const item: Item = { ...askFor(["grocery store"]), osm: [
    { presetId: "shop/supermarket", name: "Supermarket", tags: { shop: "supermarket" } },
    { presetId: "shop", name: "Shop", tags: { shop: "*" } },
  ] };
  assert.deepEqual([...broaderOsmKinds(item)], [1]);
  // The same kind twice: neither is broader than the other.
  const twice: Item = { ...askFor(["shop"]), osm: [
    { presetId: "shop", name: "Shop", tags: { shop: "*" } },
    { presetId: "shop", name: "Shop", tags: { shop: "*" } },
  ] };
  assert.equal(broaderOsmKinds(twice).size, 0);
});

test("Google is searched around the OSM places near the route, inside the walk's area", async () => {
  const { focusBox } = await import("../src/places/candidates.js");
  const area = { south: 46.70, north: 46.80, west: 23.50, east: 23.70 };
  assert.deepEqual(focusBox([], area), area, "no OSM places: the whole area");
  const b = focusBox([{ lat: 46.77, lng: 23.59 }, { lat: 46.772, lng: 23.595 }], area);
  assert.ok(b.south < 46.77 && b.south > 46.765 && b.north > 46.772 && b.north < 46.777);
  assert.ok(b.west < 23.59 && b.east > 23.595);
  const edge = focusBox([{ lat: 46.799, lng: 23.699 }], area);
  assert.equal(edge.north, 46.80);
  assert.equal(edge.east, 23.70);
});
