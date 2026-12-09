/**
 * Ratings adjusted for the number of reviews (a Bayesian average, the form IMDb published for its Top 250):
 *   adjusted = (reviews × rating + m × average) / (reviews + m)
 * A 5-star rating from one review is pulled almost to the city average; a 4.5 from a thousand reviews keeps its value.
 * A place without a rating (e.g. only in OSM) counts as exactly average — unknown, not bad.
 * `average` and `m` are in params.ts.
 */
import { PARAMS } from "../params.js";

export function adjustedRating(rating: number | null, reviews: number | null, cityMean?: number): number {
  const mean = cityMean ?? PARAMS.ratingPriorMean.value;
  if (rating == null) return mean;
  const n = Math.max(0, reviews ?? 0);
  const m = PARAMS.ratingPriorReviews.value;
  return (n * rating + m * mean) / (n + m);
}

/**
 * Average rating of one kind of place, from the rated places found for it, pulled towards the city average when
 * few are rated (a Bayesian average over places, with params.kindRatingPriorPlaces as its "m").
 * Kinds differ a lot (supermarkets 3.9, cafes 4.65 in Cluj), so with one city-wide average every rated
 * supermarket looked worse than an unrated one.
 */
export function kindRatingMean(ratings: Array<number | null>, cityMean?: number): number {
  const base = cityMean ?? PARAMS.ratingPriorMean.value;
  const rated = ratings.filter((r): r is number => r != null);
  const k = PARAMS.kindRatingPriorPlaces.value;
  return (rated.reduce((s, r) => s + r, 0) + k * base) / (rated.length + k);
}
