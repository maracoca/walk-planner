/**
 * Candidate places for each item, from the city's OSM places and from Google.
 *
 * Places are searched in the area the walk could reach: going start → place → end
 * in a straight line must not be longer than the walk could be (from the time
 * budget, or the start–end distance plus a slack). The same place found in both
 * sources is merged. Before any shortlist is made, places that can never be part
 * of a plan are dropped (canFit): too far for the budget once the item's shortest
 * stay is counted, or closed at every time the walk could get there.
 *
 * The kinds searched are sometimes broader than what was asked: Google's "athletic field" for "a football pitch", or
 * OSM's general "pitch" chosen next to "soccer pitch". Places found only through such a broader kind are checked
 * against the person's own words by the same LLM check as wishes; the ones that clearly are something else
 * ("Match Ball Tennis Club", a pitch tagged sport=tennis) are dropped.
 */
import type { BBox, CityData, OsmPlace } from "../data/cityTypes.js";
import { PARAMS, metersPerMinute } from "../params.js";
import { haversineMeters } from "../routing/router.js";
import type { Item } from "../types.js";
import { openFor, searchPlaces, type GooglePlace } from "./google.js";
import { parseOsmHours, utcOffsetMinutes, type OpeningHours } from "./osmHours.js";
import { minimumStay } from "../planning/stays.js";
import { checkWish, type WishFit } from "./wishCheck.js";
import { adjustedRating, kindRatingMean } from "./rating.js";

export interface Candidate {
  id: string;
  name: string;
  lat: number;
  lng: number;
  /** Google's rating as shown to the user. */
  rating: number | null;
  ratingCount: number | null;
  address: string | null;
  source: "google" | "osm" | "both";
  google: GooglePlace | null;
  osmTags: Record<string, string> | null;
  /** Weekly opening hours from Google, else from OSM's opening_hours tag; null = unknown. */
  hours: OpeningHours | null;
  hoursSource: "google" | "osm" | null;
  /** How the place fits the item's wish; null when the item has no wish. */
  wish: WishFit | null;
  /** The OSM place this is or was merged with, and its own name (null when it has none); null for Google only. */
  osm: { id: string; name: string | null } | null;
}

export interface ItemCandidates {
  candidates: Candidate[];
  /** OSM places of this item's kinds in the whole city; null when the item has no OSM kind. */
  cityCount: number | null;
  /**
   * none: no wish; confirmed: at least one place was confirmed to fit (confirmed places count as closer,
   * params.wishConfirmedBonusMinutes); unconfirmed: none could be confirmed, places that may fit are used;
   * no_match: every place checked clearly does not fit. Places that clearly do not fit are always dropped.
   */
  wishStatus: "none" | "confirmed" | "unconfirmed" | "no_match";
  /** Average rating of this item's kind of place, from the places found for it (see kindRatingMean). */
  ratingMean: number;
  /**
   * Places found but dropped before shortlisting: they can never fit (see canFit), or they were found through a
   * broader Google type and are clearly another kind of place than asked.
   */
  dropped: { tooFar: number; closed: number; otherKind: number };
}

interface Point {
  lat: number;
  lng: number;
}

export function reachLimitMeters(origin: Point, dest: Point, budgetMinutes: number | null): number {
  const direct = haversineMeters(origin, dest);
  if (budgetMinutes != null) return Math.max(direct, budgetMinutes * metersPerMinute());
  return direct + PARAMS.searchSlackMeters.value;
}

/**
 * Can this place be part of any plan? Uses straight-line distance, which is never longer than the walk,
 * so a place is only dropped when no plan could use it:
 *  too_far  start → place → end alone, plus the item's shortest stay, exceeds the budget;
 *  closed   by Google's opening hours, not open for that stay at any time the walk could arrive
 *           (from the straight-line arrival to the latest arrival that still reaches the end in time).
 * Without a budget only the opening hours are checked, for arrivals up to params.maxBudgetMinutes after the earliest.
 */
export function canFit(
  p: Point,
  hours: OpeningHours | null,
  origin: Point,
  dest: Point,
  budgetMinutes: number | null,
  minStayMinutes: number,
  startMs: number,
): "ok" | "too_far" | "closed" {
  const mpm = metersPerMinute();
  const earliest = haversineMeters(origin, p) / mpm;
  const latest =
    budgetMinutes != null ? budgetMinutes - minStayMinutes - haversineMeters(p, dest) / mpm : earliest + PARAMS.maxBudgetMinutes.value;
  if (earliest > latest + 1e-9) return "too_far";
  if (!hours?.periods) return "ok";
  // Minute steps; the last step lands exactly on the latest arrival.
  for (let a = earliest; ; a = Math.min(a + 1, latest)) {
    if (openFor(hours, startMs, a, minStayMinutes)) return "ok";
    // Written so that a time that is not a number also ends the loop.
    if (!(a < latest)) return "closed";
  }
}

/** Bounding box of the ellipse start → place → end ≤ limit (generous, for the Google search). */
function areaBox(origin: Point, dest: Point, limit: number): BBox {
  const pad = limit / 2;
  const dLat = pad / 111_320;
  const midLat = (origin.lat + dest.lat) / 2;
  const dLng = pad / (111_320 * Math.cos((midLat * Math.PI) / 180));
  const mid = { lat: midLat, lng: (origin.lng + dest.lng) / 2 };
  return { south: mid.lat - dLat, north: mid.lat + dLat, west: mid.lng - dLng, east: mid.lng + dLng };
}

/**
 * The box around these places plus params.googleFocusPadMeters, kept inside `area`; `area` itself when there are none.
 */
export function focusBox(places: Point[], area: BBox): BBox {
  if (places.length === 0) return area;
  const pad = PARAMS.googleFocusPadMeters.value;
  const lats = places.map((p) => p.lat), lngs = places.map((p) => p.lng);
  const dLat = pad / 111_320;
  const dLng = pad / (111_320 * Math.cos((((Math.min(...lats) + Math.max(...lats)) / 2) * Math.PI) / 180));
  return {
    south: Math.max(area.south, Math.min(...lats) - dLat),
    north: Math.min(area.north, Math.max(...lats) + dLat),
    west: Math.max(area.west, Math.min(...lngs) - dLng),
    east: Math.min(area.east, Math.max(...lngs) + dLng),
  };
}

function normName(s: string | null): string {
  return (s ?? "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N} ]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function similarNames(a: string | null, b: string | null): boolean {
  const x = normName(a), y = normName(b);
  if (!x || !y) return false;
  if (x.includes(y) || y.includes(x)) return true;
  const wa = new Set(x.split(" ")), wb = new Set(y.split(" "));
  const shared = [...wa].filter((w) => wb.has(w)).length;
  return shared / Math.min(wa.size, wb.size) >= 0.5;
}

/**
 * Are these the same real place? Two items can find one cafe under different sources: the same OSM or Google id, or a
 * Google place and an OSM place close together with similar names (the rule that merges them within one item).
 */
export function samePlace(a: Candidate, b: Candidate): boolean {
  if (a.id === b.id || (a.osm && b.osm && a.osm.id === b.osm.id)) return true;
  const [g, o] = a.google && !a.osm ? [a, b] : [b, a];
  // Only a place known to one source alone can still be the other's twin.
  if (!g.google || g.osm || o.google || !o.osm) return false;
  return haversineMeters(g, o) <= PARAMS.mergeDistanceMeters.value && similarNames(o.osm.name, g.name);
}

/** The person's search phrase that names this Google type ("cafe" for cafe), or undefined when the type is named differently. */
function phraseFor(item: Item, type: string): string | undefined {
  const typeName = type.replace(/_/g, " ").toLowerCase();
  return item.search.find((s) => s.toLowerCase().includes(typeName) || typeName.includes(s.toLowerCase()));
}

/**
 * Is this Google type what the person asked for, by name? When it is not ("athletic field" for "football pitch"),
 * the type may be broader, and places found only through it are checked against the person's words.
 */
export function typeNamesWhatWasAsked(item: Item, type: string): boolean {
  return phraseFor(item, type) !== undefined;
}

/** The person's own phrase for this Google type when one fits, otherwise the type's name. */
export function googleText(item: Item, type: string): string {
  const phrase = phraseFor(item, type) ?? type.replace(/_/g, " ").toLowerCase();
  return [item.details, phrase].filter((s) => s.trim()).join(" ");
}

/**
 * OSM kinds of the item that contain a more specific kind of the same item (general "pitch" next to "soccer pitch",
 * any "shop" next to "supermarket": every supermarket is a shop, not the other way round). Places matched only by
 * these may be another kind.
 */
export function broaderOsmKinds(item: Item): Set<number> {
  const covers = (general: Record<string, string>, specific: Record<string, string>) =>
    Object.entries(general).every(([k, v]) => specific[k] !== undefined && (v === "*" || specific[k] === v));
  const out = new Set<number>();
  item.osm.forEach((k, i) => {
    if (item.osm.some((other, j) => j !== i && covers(k.tags, other.tags) && !covers(other.tags, k.tags))) out.add(i);
  });
  return out;
}

/** The facts the LLM check may judge a place by. */
function factsFor(c: Candidate) {
  return { id: c.id, name: c.name, googleTypes: c.google?.types ?? [], summary: c.google?.summary ?? null, googleFacts: c.google?.facts ?? null, osmTags: c.osmTags };
}

/**
 * Some candidates closest to the route, some best-rated within reach. "Closest" counts a place confirmed
 * to fit the wish as params.wishConfirmedBonusMinutes closer, as the planner does.
 */
export function choosePool(all: Candidate[], detourOf: (p: Point) => number, ratingMean?: number): Candidate[] {
  const total = PARAMS.candidatesPerItem.value;
  const byRating = Math.min(PARAMS.candidatesByRating.value, total);
  const bonusMeters = PARAMS.wishConfirmedBonusMinutes.value * metersPerMinute();
  const detour = (c: Candidate) => detourOf(c) - (c.wish === "yes" ? bonusMeters : 0);
  const near = [...all].sort((a, b) => detour(a) - detour(b));
  const picked = new Set(near.slice(0, total - byRating));
  // Best-rated by the adjusted rating, so a 5-star place with one review does not outrank a well-proven one.
  const adj = (c: Candidate) => adjustedRating(c.rating, c.ratingCount, ratingMean);
  const rated = all.filter((c) => c.rating != null && !picked.has(c)).sort((a, b) => adj(b) - adj(a) || detour(a) - detour(b));
  for (const c of rated.slice(0, byRating)) picked.add(c);
  for (const c of near) {
    if (picked.size >= total) break;
    picked.add(c);
  }
  return [...picked];
}

/** What the user said about a plan they already saw. */
export interface Choices {
  /** Places to replace if anything else fits ("other places"), by candidate id. */
  avoid: string[];
  /** The places the user wants for an item, by candidate id. */
  choose: Array<{ itemId: string; placeId: string }>;
}

export const NO_CHOICES: Choices = { avoid: [], choose: [] };

/** A merged place can come back as its OSM half alone, so both ids count. */
export const isPlace = (c: Candidate, id: string): boolean => c.id === id || c.osm?.id === id;

/**
 * The shortlist, when the user asked for other places or picked some: new places first, then the picked ones, then the
 * nearest avoided ones, which the planner uses only when nothing else fits.
 */
export function poolWithChoices(all: Candidate[], detourOf: (p: Point) => number, ratingMean: number, itemId: string, choices: Choices): Candidate[] {
  const avoided = (c: Candidate) => choices.avoid.some((id) => isPlace(c, id));
  const picked = (c: Candidate) => choices.choose.some((x) => x.itemId === itemId && isPlace(c, x.placeId));
  const pool = new Set(choosePool(all.filter((c) => !avoided(c)), detourOf, ratingMean));
  for (const c of all) if (picked(c)) pool.add(c);
  const old = all.filter((c) => avoided(c) && !pool.has(c)).sort((a, b) => detourOf(a) - detourOf(b));
  for (const c of old.slice(0, PARAMS.avoidedCandidates.value)) pool.add(c);
  return [...pool];
}

/** Places of recent plans, so that a new route during a walk knows their opening hours without a new search. In memory only. */
const recent = new Map<string, Candidate>();

function remember(list: ItemCandidates[]): ItemCandidates[] {
  for (const { candidates } of list) {
    for (const c of candidates) {
      recent.delete(c.id);
      recent.set(c.id, c);
    }
  }
  for (const id of recent.keys()) {
    if (recent.size <= PARAMS.recentPlaces.value) break;
    recent.delete(id);
  }
  return list;
}

/** The opening hours of a place of a recent plan; null when unknown. */
export const recentHours = (placeId: string): Candidate["hours"] => recent.get(placeId)?.hours ?? null;

/** A place the app already has from an earlier plan (a stop still to come when the user left the route). */
export interface GivenPlace {
  itemId: string;
  placeId: string;
  name: string;
  lat: number;
  lng: number;
  source: Candidate["source"];
  rating: number | null;
  ratingCount: number | null;
  address: string | null;
}

/** The given places as each item's only candidates. Nothing is searched; opening hours are unknown after a server restart. */
export function givenCandidates(items: Item[], given: GivenPlace[], ratingMean: number): ItemCandidates[] {
  return items.map((item) => ({
    candidates: given
      .filter((g) => g.itemId === item.id)
      .map(
        (g): Candidate =>
          recent.get(g.placeId) ?? {
            id: g.placeId, name: g.name, lat: g.lat, lng: g.lng, rating: g.rating, ratingCount: g.ratingCount, address: g.address, source: g.source,
            google: null, osmTags: null, hours: null, hoursSource: null, wish: null, osm: null,
          },
      ),
    cityCount: null,
    wishStatus: "none",
    ratingMean,
    dropped: { tooFar: 0, closed: 0, otherKind: 0 },
  }));
}

export async function findCandidates(
  city: CityData,
  items: Item[],
  origin: Point,
  dest: Point,
  budgetMinutes: number | null,
  startMs: number,
  choices: Choices = NO_CHOICES,
): Promise<ItemCandidates[]> {
  const limit = reachLimitMeters(origin, dest, budgetMinutes);
  const box = areaBox(origin, dest, limit);
  const reachable = (p: Point) => haversineMeters(origin, p) + haversineMeters(p, dest) <= limit;
  // OSM's opening hours are local times; the city's offset at the start of the walk turns them into real times.
  const tz = city.config.timeZone;
  const cityOffset = tz ? utcOffsetMinutes(tz, startMs) : null;
  const hoursOf = (g: GooglePlace | null, tags: Record<string, string> | undefined | null): Pick<Candidate, "hours" | "hoursSource"> => {
    if (g?.periods?.length) return { hours: { periods: g.periods, utcOffsetMinutes: g.utcOffsetMinutes ?? cityOffset }, hoursSource: "google" };
    const periods = cityOffset != null ? parseOsmHours(tags?.opening_hours) : null;
    return periods ? { hours: { periods, utcOffsetMinutes: cityOffset }, hoursSource: "osm" } : { hours: null, hoursSource: null };
  };
  const detour = (p: Point) => haversineMeters(origin, p) + haversineMeters(p, dest);

  const found = await Promise.all(
    items.map(async (item) => {
      // OSM
      const osmAll = new Map<string, OsmPlace>();
      // Places matched by a specific kind; the others came only through a broader one (see broaderOsmKinds).
      const broader = broaderOsmKinds(item);
      const osmSpecific = new Set<string>();
      item.osm.forEach((kind, i) => {
        for (const p of city.placesMatching(kind.tags)) {
          osmAll.set(p.id, p);
          if (!broader.has(i)) osmSpecific.add(p.id);
        }
      });
      const cityCount = item.osm.length ? osmAll.size : null;
      const osm = [...osmAll.values()].filter(reachable);

      // Google: around the OSM places closest to the route that could fit (the whole area when OSM has none).
      const minStay = minimumStay(item.stayMinutes, item.stayFixed);
      const usable = osm.filter((o) => canFit(o, hoursOf(null, o.tags).hours, origin, dest, budgetMinutes, minStay, startMs) === "ok");
      const focus = focusBox([...usable].sort((a, b) => detour(a) - detour(b)).slice(0, PARAMS.googleFocusPlaces.value), box);
      const hasWish = item.details.trim().length > 0;
      const googleLists = await Promise.all(item.googleTypes.map((t) => searchPlaces(t, googleText(item, t), focus, hasWish)));
      const google = new Map<string, GooglePlace>();
      // Places found through a type that names what was asked; the others may be a broader kind.
      const namedKind = new Set<string>();
      googleLists.forEach((list, t) => {
        const named = typeNamesWhatWasAsked(item, item.googleTypes[t]);
        for (const g of list) {
          if (!reachable(g)) continue;
          google.set(g.id, g);
          if (named) namedKind.add(g.id);
        }
      });

      // Merge: a Google place and an OSM place close together with similar names are one place.
      const out: Candidate[] = [];
      const mergedOsm = new Set<string>();
      // Candidates found only through broader kinds (in each source they come from): checked below.
      const unsureIds = new Set<string>();
      for (const g of google.values()) {
        const twin = osm.find(
          (o) => !mergedOsm.has(o.id) && haversineMeters(o, g) <= PARAMS.mergeDistanceMeters.value && similarNames(o.name, g.name),
        );
        if (twin) mergedOsm.add(twin.id);
        if (!namedKind.has(g.id) && (!twin || !osmSpecific.has(twin.id))) unsureIds.add(g.id);
        out.push({
          id: g.id, name: g.name, lat: g.lat, lng: g.lng, rating: g.rating, ratingCount: g.ratingCount, address: g.address,
          source: twin ? "both" : "google", google: g, osmTags: twin?.tags ?? null, wish: null,
          osm: twin ? { id: twin.id, name: twin.name } : null,
          ...hoursOf(g, twin?.tags),
        });
      }
      for (const o of osm) {
        if (mergedOsm.has(o.id)) continue;
        if (!osmSpecific.has(o.id)) unsureIds.add(o.id);
        const label = o.name ?? item.osm.find((k) => Object.entries(k.tags).every(([kk, v]) => v === "*" || o.tags[kk] === v))?.name ?? item.label;
        out.push({ id: o.id, name: label, lat: o.lat, lng: o.lng, rating: null, ratingCount: null, address: null, source: "osm", google: null, osmTags: o.tags, wish: null, osm: { id: o.id, name: o.name }, ...hoursOf(null, o.tags) });
      }

      // Drop places no plan could use, so they do not take shortlist or wish-check places.
      const dropped = { tooFar: 0, closed: 0, otherKind: 0 };
      let fitting = out.filter((c) => {
        const fit = canFit(c, c.hours, origin, dest, budgetMinutes, minStay, startMs);
        if (fit === "too_far") dropped.tooFar++;
        if (fit === "closed") dropped.closed++;
        return fit === "ok";
      });

      if (!hasWish && fitting.length > 0) {
        // Places of a possibly broader kind: check the nearest against the person's words, drop clear misfits.
        // (With a wish, the wish check below reads the same words and does this too.)
        const unsure = fitting.filter((c) => unsureIds.has(c.id));
        if (unsure.length > 0) {
          const checked = [...unsure].sort((a, b) => detour(a) - detour(b)).slice(0, PARAMS.wishCheckMaxCandidates.value);
          const fits = await checkWish(item.phrase, checked.map(factsFor), "kind");
          const keep = new Set(checked.filter((c) => fits.get(c.id) !== "no").map((c) => c.id));
          const drop = new Set(unsure.filter((c) => !keep.has(c.id)).map((c) => c.id));
          dropped.otherKind = drop.size;
          fitting = fitting.filter((c) => !drop.has(c.id));
        }
      }

      // Ratings are compared within this kind of place: a 3.9 supermarket is average for a supermarket.
      const ratingMean = kindRatingMean(fitting.map((c) => c.rating), city.config.ratingMean);
      if (!hasWish || fitting.length === 0) return { candidates: poolWithChoices(fitting, detour, ratingMean, item.id, choices), cityCount, wishStatus: "none" as const, dropped, ratingMean };

      // Check the places closest to the route against the wish.
      const nearest = [...fitting].sort((a, b) => detour(a) - detour(b)).slice(0, PARAMS.wishCheckMaxCandidates.value);
      const fits = await checkWish(item.phrase, nearest.map(factsFor), "wish", item.details);
      for (const c of nearest) c.wish = fits.get(c.id) ?? "unknown";
      // Places that clearly do not fit are dropped; confirmed ones are preferred, not required (a bonus, see choosePool).
      const possible = nearest.filter((c) => c.wish !== "no");
      if (possible.length === 0) return { candidates: [], cityCount, wishStatus: "no_match" as const, dropped, ratingMean };
      const wishStatus = possible.some((c) => c.wish === "yes") ? ("confirmed" as const) : ("unconfirmed" as const);
      return { candidates: poolWithChoices(possible, detour, ratingMean, item.id, choices), cityCount, wishStatus, dropped, ratingMean };
    }),
  );
  return remember(found);
}
