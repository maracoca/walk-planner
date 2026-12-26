/**
 * Checks the body of POST /api/plan before anything is searched or planned. The items come back from the app after the
 * user edited them, so nothing in them can be trusted: a missing stay once kept the opening-hours check running
 * forever, and every Google type in an item is a paid search. Limits are in params.ts.
 */
import { PARAMS } from "../params.js";
import { streetProperty } from "../routing/streetProperties.js";
import type { Choices, GivenPlace } from "../places/candidates.js";
import type { Item, OsmKind, StreetPreference } from "../types.js";
import { UserError, type LocationInput, type PlanRequest } from "./planWalk.js";
import type { StreetRoutesRequest } from "./streetRoutes.js";

type Fields = Record<string, unknown>;

const isObject = (v: unknown): v is Fields => typeof v === "object" && v !== null && !Array.isArray(v);

function text(v: unknown, what: string, max: number): string {
  if (typeof v !== "string") throw new UserError(`${what} must be a text.`);
  if (v.length > max) throw new UserError(`${what} must be at most ${max} characters.`);
  return v;
}

function list(v: unknown, what: string, max: number): unknown[] {
  if (!Array.isArray(v)) throw new UserError(`${what} must be a list.`);
  if (v.length > max) throw new UserError(`${what} can have at most ${max} entries.`);
  return v;
}

function yesNo(v: unknown, what: string): boolean {
  if (typeof v !== "boolean") throw new UserError(`${what} must be true or false.`);
  return v;
}

/** The start or end as typed; undefined when it was not given. */
export function placeText(v: unknown, what: string): string | undefined {
  if (v == null) return undefined;
  return text(v, what, PARAMS.maxPlaceTextChars.value).trim() || undefined;
}

function location(v: unknown, what: string): LocationInput {
  if (!isObject(v)) throw new UserError(`${what} is required.`);
  if ("text" in v) return { text: placeText(v.text, what) ?? "" };
  const { lat, lng } = v;
  if (typeof lat !== "number" || typeof lng !== "number" || !(Math.abs(lat) <= 90) || !(Math.abs(lng) <= 180)) {
    throw new UserError(`${what} has no valid coordinates.`);
  }
  return { lat, lng, label: placeText(v.label, what) };
}

function osmKind(v: unknown, what: string): OsmKind {
  const max = PARAMS.maxRequestChars.value;
  if (!isObject(v) || !isObject(v.tags)) throw new UserError(`${what} is not a kind of place.`);
  const tags = Object.entries(v.tags).map(([k, value]) => [k, text(value, what, max)] as const);
  // No tags would match every place in the city.
  if (tags.length === 0) throw new UserError(`${what} is not a kind of place.`);
  return { presetId: text(v.presetId, what, max), name: text(v.name, what, max), tags: Object.fromEntries(tags) };
}

function planItem(v: unknown, n: number): Item {
  const at = `Item ${n + 1}`;
  if (!isObject(v)) throw new UserError(`${at} is not valid.`);
  const maxText = PARAMS.maxRequestChars.value, maxKinds = PARAMS.maxKindsPerItem.value;

  const stay = v.stayMinutes;
  if (typeof stay !== "number" || !(stay >= 0) || stay > PARAMS.maxBudgetMinutes.value) {
    throw new UserError(`${at}: stayMinutes must be between 0 and ${PARAMS.maxBudgetMinutes.value}.`);
  }
  if (typeof v.count !== "number" || !(v.count >= 1) || !Number.isFinite(v.count)) throw new UserError(`${at}: count must be at least 1.`);
  if (v.order != null && !Number.isFinite(v.order)) throw new UserError(`${at}: order must be a number or null.`);
  if (v.pace !== "quick" && v.pace !== "normal" && v.pace !== "long") throw new UserError(`${at}: pace must be quick, normal or long.`);

  return {
    id: text(v.id, `${at}: id`, maxText),
    phrase: text(v.phrase, `${at}: phrase`, maxText),
    label: text(v.label, `${at}: label`, maxText),
    details: text(v.details, `${at}: details`, maxText),
    search: list(v.search, `${at}: search`, maxKinds).map((s) => text(s, `${at}: search`, maxText)),
    osm: list(v.osm, `${at}: osm`, maxKinds).map((k) => osmKind(k, `${at}: osm`)),
    googleTypes: [...new Set(list(v.googleTypes, `${at}: googleTypes`, maxKinds).map((s) => text(s, `${at}: googleTypes`, maxText)))],
    required: yesNo(v.required, `${at}: required`),
    order: (v.order as number | null | undefined) ?? null,
    count: Math.min(PARAMS.maxCountPerItem.value, Math.round(v.count)),
    pace: v.pace,
    stayMinutes: stay,
    stayFixed: yesNo(v.stayFixed, `${at}: stayFixed`),
  };
}

function streetPreference(v: unknown): StreetPreference {
  const prop = isObject(v) && typeof v.property === "string" ? streetProperty(v.property as StreetPreference["property"]) : undefined;
  if (!isObject(v) || !prop) throw new UserError("Unknown street preference.");
  if (v.mode !== "prefer" && v.mode !== "require") throw new UserError(`${prop.label}: mode must be prefer or require.`);
  return { property: prop.id, label: prop.label, mode: v.mode };
}

function givenPlace(v: unknown): GivenPlace {
  if (!isObject(v)) throw new UserError("A place is not valid.");
  const max = PARAMS.maxRequestChars.value;
  const at = location({ lat: v.lat, lng: v.lng }, "A place") as { lat: number; lng: number };
  if (v.source !== "google" && v.source !== "osm" && v.source !== "both") throw new UserError("A place has no valid source.");
  const number = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
  return {
    itemId: text(v.itemId, "places: itemId", max),
    placeId: text(v.placeId, "places: placeId", max),
    name: text(v.name, "places: name", max),
    lat: at.lat,
    lng: at.lng,
    source: v.source,
    rating: number(v.rating),
    ratingCount: number(v.ratingCount),
    address: v.address == null ? null : text(v.address, "places: address", max),
  };
}

/** Place ids are only compared with the ones found for this request, never searched. */
function choices(avoid: unknown, choose: unknown): Choices | undefined {
  if (avoid == null && choose == null) return undefined;
  const id = (v: unknown, what: string) => text(v, what, 300);
  return {
    avoid: list(avoid ?? [], "avoid", 200).map((v) => id(v, "avoid")),
    choose: list(choose ?? [], "choose", 100).map((v) => {
      if (!isObject(v)) throw new UserError("choose is not valid.");
      return { itemId: id(v.itemId, "choose: itemId"), placeId: id(v.placeId, "choose: placeId") };
    }),
  };
}

/** How closely to follow the street wishes; only the strengths the slider uses. */
function strength(v: unknown): number | undefined {
  if (v == null) return undefined;
  if (typeof v !== "number" || !(v >= PARAMS.sliderStrongest.value - 1e-9) || !(v <= 1)) throw new UserError("The street strength is not valid.");
  return v;
}

function budget(v: unknown): number | null {
  if (v != null && !Number.isFinite(v)) throw new UserError("budgetMinutes must be a number or null.");
  return (v as number | null | undefined) ?? null;
}

const streets = (v: unknown): StreetPreference[] => {
  const all = list(v ?? [], "street", 20).map(streetPreference);
  return all.filter((p, i) => all.findIndex((x) => x.property === p.property) === i);
};

/** The body of POST /api/streets (the street slider). */
export function parseStreetRoutesRequest(body: unknown): StreetRoutesRequest {
  if (!isObject(body)) throw new UserError("The request is not valid.");
  const points = list(body.points, "points", PARAMS.maxSlots.value + 2).map((v) => {
    if (!isObject(v)) throw new UserError("A point is not valid.");
    const { lat, lng } = location({ lat: v.lat, lng: v.lng }, "A point") as { lat: number; lng: number };
    const stay = v.stayMinutes ?? 0;
    if (typeof stay !== "number" || !(stay >= 0) || stay > PARAMS.maxBudgetMinutes.value) throw new UserError("A point has no valid stay.");
    return { lat, lng, stayMinutes: stay, placeId: v.placeId == null ? null : text(v.placeId, "points: placeId", 300) };
  });
  if (points.length < 2) throw new UserError("points needs at least a start and an end.");
  return {
    points,
    street: streets(body.street),
    budgetMinutes: budget(body.budgetMinutes),
    departAt: body.departAt == null ? undefined : text(body.departAt, "departAt", 100),
    strength: strength(body.strength),
    onTheWay: body.onTheWay === true,
  };
}

export function parsePlanRequest(body: unknown): PlanRequest {
  if (!isObject(body)) throw new UserError("The request is not valid.");
  return {
    origin: location(body.origin, "The start"),
    destination: location(body.destination, "The end"),
    budgetMinutes: budget(body.budgetMinutes),
    departAt: body.departAt == null ? undefined : text(body.departAt, "departAt", 100),
    items: list(body.items, "items", PARAMS.maxItemsPerRequest.value).map(planItem),
    street: streets(body.street),
    streetStrength: strength(body.streetStrength),
    choices: choices(body.avoid, body.choose),
    places: body.places == null ? undefined : list(body.places, "places", 100).map(givenPlace),
  };
}
