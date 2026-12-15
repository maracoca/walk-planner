/**
 * What the street export writes for one walkable OSM way: the answers to learn
 * (lit, paved, sidewalk) and what is known about the way besides them.
 *
 * The answers use the same rules as the router (judgeStreet), so a learned
 * guess means exactly what a mapped tag means. Tags that give the answer
 * away (lit, surface, smoothness, sidewalk*) are never written as features.
 */
import { judgeStreet, streetProperty } from "../routing/streetProperties.js";

type Tags = Record<string, string>;

/** 1 = good, 0 = bad, null = unknown (not mapped). */
export type Answer = 1 | 0 | null;

const CAR_FREE = new Set(["pedestrian", "footway", "path", "steps", "cycleway", "bridleway", "corridor", "track", "living_street"]);

/** Sidewalks are a question only on roads that cars use; footways and car-free paths are walkable by themselves. */
export function sidewalkApplies(tags: Tags): boolean {
  return !CAR_FREE.has(tags.highway) && tags.footway !== "sidewalk";
}

function answerFrom(propId: string, tags: Tags): Answer {
  const j = judgeStreet(streetProperty(propId)!, tags);
  return j === "good" ? 1 : j === "bad" ? 0 : null;
}

const SIDEWALK_KEYS = ["sidewalk", "sidewalk:both", "sidewalk:left", "sidewalk:right"];

/**
 * Does this road have a sidewalk? "separate" means yes: the sidewalk is drawn as its own way. (The router judges
 * the road line itself, where "separate" means you would walk in the road, so its rule says bad; the question
 * learned here is whether the street has a sidewalk at all.)
 */
function sidewalkAnswer(tags: Tags): Answer {
  if (!sidewalkApplies(tags)) return null;
  if (SIDEWALK_KEYS.some((k) => tags[k] === "separate")) return 1;
  // Only the sidewalk tags count here: the router's other sidewalk rules (car-free ways) are not something to learn.
  return answerFrom("sidewalk", tags);
}

export function answers(tags: Tags): { lit: Answer; paved: Answer; sidewalk: Answer } {
  return {
    lit: answerFrom("lit", tags),
    paved: answerFrom("paved", tags),
    sidewalk: sidewalkAnswer(tags),
  };
}

/** Keys that hold (or give away) an answer; never used as features. */
export const ANSWER_KEYS = new Set(["lit", "surface", "smoothness", "sidewalk", "sidewalk:both", "sidewalk:left", "sidewalk:right"]);

/** Speed limit in km/h, or null when missing or not a number ("RO:urban", "walk", "signals"). */
export function maxspeedKmh(value: string | undefined): number | null {
  if (!value) return null;
  const m = /^\s*(\d+(?:\.\d+)?)\s*(mph|km\/h|kmh)?\s*$/i.exec(value);
  if (!m) return null;
  const n = Number(m[1]);
  return m[2]?.toLowerCase() === "mph" ? Math.round(n * 1.609) : n;
}

/** Tags on the way that are not answers: how carefully the way is mapped. */
export function otherTagCount(tags: Tags): number {
  return Object.keys(tags).filter((k) => !ANSWER_KEYS.has(k) && !k.startsWith("sidewalk:")).length;
}

/** One CSV field, quoted when needed. null/undefined become an empty field. */
export function csvField(v: string | number | boolean | null | undefined): string {
  if (v === null || v === undefined) return "";
  const s = typeof v === "boolean" ? (v ? "1" : "0") : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** What a point of interest counts as, for the "what is nearby" features; null = not counted. */
export type PoiKind = "lamp" | "shop" | "food" | "stop";

export function poiKind(tags: Tags): PoiKind | null {
  if (tags.highway === "street_lamp") return "lamp";
  if (tags.highway === "bus_stop" || tags.railway === "tram_stop" || tags.public_transport === "platform") return "stop";
  if (tags.shop) return "shop";
  if (["restaurant", "cafe", "bar", "pub", "fast_food", "ice_cream"].includes(tags.amenity)) return "food";
  return null;
}
