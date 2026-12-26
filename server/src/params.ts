/**
 * Every number the app depends on, in one place.
 *
 * Each entry says where it comes from:
 *   sourced     taken from a reference (named in `note`)
 *   assumed     a design choice; the evaluation varies it to see how much it matters
 *   cost-limit  bounds API calls, memory or search time, not result quality
 */

export type Provenance = "sourced" | "assumed" | "cost-limit";

export interface Param {
  value: number;
  provenance: Provenance;
  note: string;
}

function p(value: number, provenance: Provenance, note: string): Param {
  return { value, provenance, note };
}

export const PARAMS = {
  // Walking
  walkingSpeedKmh: p(
    5,
    "sourced",
    "Comfortable adult walking speed is about 1.3-1.4 m/s (Bohannon 1997, Age and Ageing 26:15-19); 5 km/h = 1.39 m/s.",
  ),
  snapMaxMeters: p(
    150,
    "assumed",
    "A place or endpoint farther than this from any walkable street is treated as unreachable.",
  ),

  // Street preferences
  preferenceMaxExtraPercent: p(
    12,
    "sourced",
    "Soft street preferences may make a walk at most this much longer than the shortest. Quercia et al. 2014 ('The Shortest Path to Happiness', ACM Hypertext) found preferred routes were on average about 12% longer than the shortest. Varied in the evaluation.",
  ),
  preferenceFactorSteps: p(
    6,
    "cost-limit",
    "How many preference strengths are tried per walk when looking for the strongest one that stays within the allowed extra length.",
  ),

  jointPreferenceStrength: p(
    0.7,
    "assumed",
    "In the joint street-preference mode, a good street counts as this fraction of its length (a bad one as length / this) when choosing stops and routes. The middle of the strengths the separate mode tries (0.5-1). Varied in the evaluation.",
  ),

  besideMainRoadMeters: p(
    25,
    "assumed",
    "A street or path roughly parallel to a main road and within this distance of its centre line counts as along that road, not as away from traffic. Sidewalks usually lie 5-15 m from the centre line, more on wide boulevards.",
  ),

  // The street slider (routes for the same stops, from the fastest to the one with the most of what the user wants)
  sliderMaxExtraPercent: p(25, "assumed", "The user sees what each route costs and picks it, so it may be longer than the 12% the app allows on its own."),
  sliderStrongest: p(0.35, "assumed", "The strongest street preference tried for the slider: a good street counts as this fraction of its length."),
  sliderSteps: p(12, "cost-limit", "How many preference strengths are tried for the slider."),
  sliderMaxRoutes: p(5, "assumed", "Most routes on the slider."),
  sliderSameWayMeters: p(40, "assumed", "Two routes closer together than this are the same way there (the two sides of a wide road). Same distance as offRouteMeters."),
  sliderDifferentShare: p(0.1, "assumed", "A route gets its own place on the slider only when at least this share of it goes a different way than every other one."),
  sliderMinGainPoints: p(5, "assumed", "... and when this much more of the walk (percentage points, averaged over the wishes) is on wanted streets than on the next faster one."),
  sliderSameWayExtraPercent: p(2, "assumed", "The first route may be this much longer than the shortest one when it goes the same way but on better streets (the sidewalk instead of the road)."),

  // Finding places
  searchSlackMeters: p(
    1000,
    "assumed",
    "Without a time budget, a place is a candidate when going start → place → end is at most this much longer (straight line) than start → end.",
  ),
  candidatesPerItem: p(
    8,
    "cost-limit",
    "Closest candidates per requested item handed to the planner. Keeps the exact search small.",
  ),
  candidatesByRating: p(
    4,
    "assumed",
    "Of the candidates per item, this many are the best-rated places within reach; the rest are the ones closest to the route. Without it, small unrated places next to the route crowd out well-known ones.",
  ),
  wishCheckMaxCandidates: p(
    20,
    "cost-limit",
    "For an item with a wish ('modern', 'catholic'), at most this many candidates closest to the route are checked against the wish.",
  ),
  googleResultsPerSearch: p(20, "cost-limit", "Google Text Search returns at most 20 results per request."),
  googleTypeMinScore: p(
    0.5,
    "assumed",
    "Google is searched for an item only when one of Google's place types is at least this similar (cosine) to the item's phrase. Below it, Google has no category for the thing (e.g. a bench) and only OSM is used.",
  ),
  presetMinScore: p(
    0.35,
    "assumed",
    "An OSM kind of place is used only when it is at least this similar (cosine) to the item's phrase.",
  ),
  presetTopK: p(10, "cost-limit", "OSM kinds of place shown to the LLM when the best matches are close."),
  presetClearLead: p(
    0.05,
    "assumed",
    "If the best OSM kind of place beats the second by at least this much similarity, it is taken without asking the LLM.",
  ),
  googleFocusPlaces: p(
    8,
    "assumed",
    "Google is searched only around this many OSM places of the stop's kind closest to the route (and that could fit), so its 20 results are the places near the route; the OSM places then get Google's rating and hours, and Google's own places near them are found too (E37). Same as candidatesPerItem.",
  ),
  googleFocusPadMeters: p(
    300,
    "assumed",
    "Margin around those OSM places for the Google search, about 4 minutes of walking.",
  ),
  mergeDistanceMeters: p(
    40,
    "assumed",
    "A Google place and an OSM place closer than this, with similar names, are treated as the same place.",
  ),

  // Stays
  stayBriefMinutes: p(5, "assumed", "Typical stay for a 'brief' kind of place (bench, fountain, toilet). To be replaced by measured visit durations where a source exists."),
  stayShortMinutes: p(15, "assumed", "Typical stay for a 'short' kind of place (coffee to go, a shop)."),
  stayMediumMinutes: p(30, "assumed", "Typical stay for a 'medium' kind of place (a cafe, a church, a park)."),
  stayLongMinutes: p(60, "assumed", "Typical stay for a 'long' kind of place (a museum, a restaurant meal)."),
  paceQuickFactor: p(0.5, "assumed", "A stay the user calls quick is this fraction of the typical stay."),
  paceLongFactor: p(1.5, "assumed", "A stay the user calls long is this multiple of the typical stay."),
  stayStepMinutes: p(5, "assumed", "Stays are rounded to this step; also the shortest stay."),

  // Planner
  optionalShareOfSpareTime: p(
    0.2,
    "assumed",
    "An optional stop ('if there's one along the way', 'if there's time') may add at most this share of the time left after the plan with only the required stops (without a time budget: of that plan's walk). 30 minutes left: 6 minutes. About the size of detours measured elsewhere: drivers' refuelling detours of about 5.6 minutes on 27.6-minute trips (Kuby, Kelley & Schoenemann 2013, Transportation Research Part D 25), walking routes 12-25 % longer than the shortest (Quercia et al. 2014; Malleson et al. 2018; Ge et al. 2023). Those are shares of the trip, not of spare time, so the value is an assumption. Varied in the evaluation (E42).",
  ),
  recentPlaces: p(5_000, "cost-limit", "Places of recent plans kept in memory for new routes during a walk."),
  avoidedCandidates: p(3, "cost-limit", "When the user asks for other places, this many of the places already shown stay available per item, for when nothing else fits."),
  avoidPenaltyMinutes: p(10_000, "assumed", "A place the user asked to replace counts as this much worse: more than any walk, so it is used only when the stop would be lost without it."),

  ratingPriorMean: p(
    4.35,
    "sourced",
    "Average Google rating of places (measured: 1,375 rated places from the app's Google searches in Cluj, 2026-11-18). Fallback when a city has no ratingMean of its own in cities.json. A rating from few reviews is pulled towards it; a place without a rating counts as exactly this.",
  ),
  ratingPriorReviews: p(
    50,
    "assumed",
    "How many reviews it takes before a place's own rating counts as much as the city average (the 'm' of a Bayesian average, as in IMDb's published Top 250 formula). The median place in Cluj has about 60 reviews.",
  ),
  kindRatingPriorPlaces: p(
    5,
    "assumed",
    "How many rated places of a kind it takes before the kind's own average rating counts as much as the city average. The average of each kind is taken from the places found for that stop (Cluj, saved searches: post offices 2.6, supermarkets 3.9, cafes 4.65, dentists 5.0 on average), so a place is compared with places of its own kind, and a place without a rating counts as average for its kind.",
  ),
  wishConfirmedBonusMinutes: p(
    5,
    "assumed",
    "A place confirmed to fit the item's wish ('with a terrace') counts as this many walking minutes closer than one whose fit is unknown. Same size as the detour allowed for an optional stop: a confirmed wish is worth about one optional detour. Places that clearly do not fit are dropped.",
  ),
  ratingStarShareOfWalk: p(
    0.3,
    "sourced",
    "One more star of rating is worth this fraction of the walking time (see ratingReferenceFromBudget), so a better place counts for more on a longer walk. Davis, Dingel, Monras & Morales 2019 ('How Segregated Is Urban Consumption?', Journal of Political Economy 127(4)) model restaurant visits in New York (Yelp) with log travel time; the ratio of their rating and log-travel-time coefficients, 0.24-0.55 across groups and transit/car, is the share of the trip one star is worth. 0.3 is near the low end (driving/transit and restaurants, not walking). Varied in the evaluation (E41).",
  ),
  ratingReferenceFromBudget: p(
    1,
    "assumed",
    "Which walking time the star value is a share of. 1: the time the person gave minus the shortest stays of the required stops (more time given: ratings matter more; little time: a closer, worse place wins). 0: the walk of the plan chosen without ratings (the trip, as in the study). Without a time budget always the latter. Compared in E41.",
  ),
  maxStatesPerStep: p(
    50,
    "cost-limit",
    "Most ways the exact planner keeps for one step (stops done + where you stand) that are not beaten on both time and score. A safety limit for very large requests; when it is reached the plan is marked as possibly not the best.",
  ),
  // Street questions during the walk (OSM users)
  questionMinWayMeters: p(
    50,
    "assumed",
    "A street is asked about only if the walk follows it for at least this long, so one answer covers a useful stretch.",
  ),
  questionMaxPerWalk: p(3, "assumed", "Most questions asked during one walk."),
  questionMinGapSeconds: p(180, "assumed", "Least time between two questions during a walk."),
  questionGapMargin: p(1.25, "assumed", "Streets chosen for questions lie this many times farther apart than one walks in questionMinGapSeconds, so a fast walker still gets each question."),
  questionShowSeconds: p(10, "assumed", "A question disappears on its own after this long (no answer = skipped), like Waze's pop-ups."),
  questionMinWalkedMeters: p(
    30,
    "assumed",
    "The user must have walked at least this far along a street (by GPS) before being asked about it.",
  ),
  questionNearWayMeters: p(
    25,
    "assumed",
    "A GPS position counts as 'on the street' within this distance of it (phone GPS is often 5-10 m off, more between buildings).",
  ),

  questionSeparateSidewalkMeters: p(
    20,
    "assumed",
    "A road is not asked about sidewalks when a sidewalk drawn as its own path runs alongside it (roughly parallel) within this distance of the road's centre line; such sidewalks usually lie 5-15 m from it.",
  ),

  offRouteMeters: p(40, "assumed", "During a walk, the user has left the route when farther than this from it (streets are drawn at their middle, and phone GPS is often 5-10 m off, more between buildings)."),
  offRouteSeconds: p(15, "assumed", "... for at least this long, so one bad GPS position does not change the route."),
  offRouteWalkedMeters: p(20, "assumed", "... and after walking at least this far away from it, so standing still with a wandering GPS position does not count."),
  rerouteGapSeconds: p(45, "assumed", "Least time between two new routes during a walk."),
  stopReachedMeters: p(35, "assumed", "A stop counts as reached within this distance; it is left out of a new route."),

  maxSlots: p(7, "cost-limit", "Most stops searched exactly. Larger requests keep the first items and say so."),
  maxCountPerItem: p(5, "cost-limit", "Most stops for one item ('five museums')."),
  maxBudgetMinutes: p(600, "cost-limit", "Longest time budget accepted."),
  maxRequestChars: p(500, "cost-limit", "Longest request text accepted."),
  maxPlaceTextChars: p(200, "cost-limit", "Longest start or end text accepted; it is sent to the LLM and to Google."),
  maxItemsPerRequest: p(12, "cost-limit", "Most items accepted in one plan request. The evaluation requests have at most 4, and only maxSlots stops are planned."),
  maxKindsPerItem: p(5, "cost-limit", "Most kinds of place (OSM, Google, search words) accepted per item; understanding gives at most 3. Every Google type is a paid search, so one plan needs at most maxItemsPerRequest x this many."),
} satisfies Record<string, Param>;

export const metersPerMinute = (): number => (PARAMS.walkingSpeedKmh.value * 1000) / 60;
