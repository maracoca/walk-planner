/**
 * Matches OSM tags to iD editor presets (@openstreetmap/id-tagging-schema),
 * so a place gets the same category a mapper would see in iD.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

export type Geometry = "point" | "vertex" | "line" | "area" | "relation";

export interface Preset {
  id: string;
  tags: Record<string, string>;
  keyCount: number;
  geometry: Geometry[];
  searchable: boolean;
  matchScore: number;
  /** Every tag value is "*": the preset only says which key is present (e.g. "building", "address"). */
  generic: boolean;
  /** iD's score for a full match: matchScore per exact tag, half of it per "*" tag. */
  score: number;
  /**
   * Set when this is only the older way to tag another preset (amenity=kindergarten for education=kindergarten): the
   * preset people can search for. See currentPreset.
   */
  current?: Preset;
}

interface RawPreset {
  addTags?: Record<string, string>;
  tags?: Record<string, string>;
  geometry?: Geometry[];
  searchable?: boolean;
  matchScore?: number;
}

/**
 * Hidden presets whose current one the schema does not name, or names several for (see currentPreset): what they mean
 * on a city's map. Found with the lost-places report (src/data/lostPlaces.ts).
 */
const CURRENT: Record<string, string> = {
  "amenity/bus_station": "public_transport/station_bus",
  "amenity/coworking_space": "office/coworking",
  "amenity/nursing_home": "amenity/social_facility/nursing_home",
  "amenity/recycling": "amenity/recycling_container",
  "craft/tailor": "shop/tailor",
  "highway/bus_stop": "public_transport/platform/bus_point",
  "office/travel_agent": "shop/travel_agency",
  // A stop that does not say for what: a bus stop, unless it is tagged as a rail platform (handled in current).
  "public_transport/platform_point": "public_transport/platform/bus_point",
  "railway/station": "public_transport/station_train",
};

export class PresetMatcher {
  private all = new Map<string, Preset>();
  /** Presets indexed by one of their tag keys: every candidate must have that key. */
  private byKey = new Map<string, Preset[]>();
  /** Presets with a key wildcard such as "addr:*", checked against every element. */
  private prefixPresets: Preset[] = [];

  constructor(raw: Record<string, RawPreset>) {
    const all = this.all;
    for (const [id, r] of Object.entries(raw)) {
      const tags = r.tags ?? {};
      const keys = Object.keys(tags);
      // Fallback presets ("point", "line", ...) have no tags and would match anything.
      if (keys.length === 0) continue;
      const matchScore = r.matchScore ?? 1;
      const preset: Preset = {
        id,
        tags,
        keyCount: keys.length,
        geometry: r.geometry ?? [],
        searchable: r.searchable !== false,
        matchScore,
        generic: Object.values(tags).every((v) => v === "*"),
        score: Object.values(tags).reduce((sum, v) => sum + (v === "*" ? matchScore / 2 : matchScore), 0),
      };
      all.set(id, preset);
      const plainKey = keys.find((k) => !k.endsWith("*"));
      if (plainKey === undefined) {
        this.prefixPresets.push(preset);
      } else {
        let list = this.byKey.get(plainKey);
        if (!list) this.byKey.set(plainKey, (list = []));
        list.push(preset);
      }
    }
    for (const preset of all.values()) {
      if (!preset.searchable) preset.current = currentPreset(preset, raw, all);
    }
  }

  /** The kind of place people can search for, for an element that matched `preset`; undefined when there is none. */
  current(preset: Preset, tags: Record<string, string>): Preset | undefined {
    if (preset.searchable) return preset;
    if (preset.id === "railway/station" && (tags.station === "subway" || tags.station === "light_rail")) {
      return this.all.get(`public_transport/station_${tags.station}`);
    }
    if (preset.id === "public_transport/platform_point" && tags.railway !== undefined) return this.all.get("public_transport/platform/tram_point");
    return preset.current ?? this.all.get(CURRENT[preset.id] ?? "");
  }

  static fromSchema(): PresetMatcher {
    const require = createRequire(import.meta.url);
    const file = require.resolve("@openstreetmap/id-tagging-schema/dist/presets.json");
    return new PresetMatcher(JSON.parse(readFileSync(file, "utf8")));
  }

  /**
   * Best preset whose every tag matches and whose geometry overlaps `geometries`.
   * More matching keys win, then the higher score, so "amenity=cafe" beats the
   * catch-all "amenity=*" as it does in iD.
   */
  match(tags: Record<string, string>, geometries: Geometry[]): Preset | null {
    let best: Preset | null = null;
    const consider = (p: Preset) => {
      if (best && (p.keyCount < best.keyCount || (p.keyCount === best.keyCount && p.score <= best.score))) return;
      if (!p.geometry.some((g) => geometries.includes(g))) return;
      if (!presetTagsMatch(p.tags, tags)) return;
      best = p;
    };
    for (const k in tags) {
      const list = this.byKey.get(k);
      if (list) for (const p of list) consider(p);
    }
    for (const p of this.prefixPresets) consider(p);
    return best;
  }
}

/**
 * The searchable preset an unsearchable one is the older tagging of. The schema moved schools, kindergartens and
 * universities to education=*, keeps the amenity=* presets hidden, and lists the old tag among the tags the new preset
 * adds. Most of the map still has only the old tag. Undefined when several presets list it (highway=bus_stop can be a
 * bus, tram or trolleybus stop).
 */
function currentPreset(old: Preset, raw: Record<string, RawPreset>, all: Map<string, Preset>): Preset | undefined {
  const has = (tags: Record<string, string> | undefined) => !!tags && Object.entries(old.tags).every(([k, v]) => tags[k] === v);
  const found = [...all.values()].filter((p) => p.searchable && has(raw[p.id].addTags) && !has(p.tags));
  return found.length === 1 ? found[0] : undefined;
}

function presetTagsMatch(presetTags: Record<string, string>, tags: Record<string, string>): boolean {
  for (const k in presetTags) {
    const want = presetTags[k];
    if (k.endsWith("*")) {
      const prefix = k.slice(0, -1);
      if (!Object.keys(tags).some((t) => t.startsWith(prefix))) return false;
      continue;
    }
    const have = tags[k];
    if (have === undefined) return false;
    // "building=no" and the like mean the feature is absent, so they must not satisfy "*".
    if (want === "*" ? have === "no" : have !== want) return false;
  }
  return true;
}
