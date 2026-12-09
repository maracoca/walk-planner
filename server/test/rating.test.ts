import { test } from "node:test";
import assert from "node:assert/strict";
import { adjustedRating } from "../src/places/rating.js";
import { PARAMS } from "../src/params.js";

const mean = PARAMS.ratingPriorMean.value;

test("a perfect rating from one review stays close to the average", () => {
  assert.ok(Math.abs(adjustedRating(5, 1) - mean) < 0.05);
});

test("a rating from many reviews keeps its value", () => {
  assert.ok(Math.abs(adjustedRating(4.5, 1300) - 4.5) < 0.01);
});

test("a well-proven 4.5 beats a 5.0 from two reviews", () => {
  assert.ok(adjustedRating(4.5, 1300) > adjustedRating(5, 2));
});

test("a place without a rating counts as exactly average", () => {
  assert.equal(adjustedRating(null, null), mean);
});

test("with m reviews the rating sits halfway between its own value and the average", () => {
  const m = PARAMS.ratingPriorReviews.value;
  assert.ok(Math.abs(adjustedRating(5, m) - (5 + mean) / 2) < 1e-9);
});

test("a kind's average comes from its own rated places, pulled to the city average when few", async () => {
  const { kindRatingMean } = await import("../src/places/rating.js");
  const k = PARAMS.kindRatingPriorPlaces.value;
  assert.equal(kindRatingMean([], 4.35), 4.35);
  assert.equal(kindRatingMean([null, null], 4.35), 4.35);
  const many = Array(200).fill(3.9);
  assert.ok(Math.abs(kindRatingMean(many, 4.35) - 3.9) < 0.02);
  // With k rated places, halfway between their average and the city's.
  assert.ok(Math.abs(kindRatingMean(Array(k).fill(3.9), 4.35) - (3.9 + 4.35) / 2) < 1e-9);
});

test("a well-reviewed supermarket beats an unrated one once compared with supermarkets", async () => {
  const { kindRatingMean } = await import("../src/places/rating.js");
  const profi = (city?: number) => adjustedRating(3.8, 547, city);
  // City-wide average: the unrated place (4.35) wins.
  assert.ok(profi(4.35) < adjustedRating(null, null, 4.35));
  // Supermarket average: a 4.0 with many reviews beats an unrated supermarket.
  const mean = kindRatingMean(Array(30).fill(3.9), 4.35);
  assert.ok(adjustedRating(4.0, 500, mean) > adjustedRating(null, null, mean));
});
