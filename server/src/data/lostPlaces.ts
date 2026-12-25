/**
 * What a city build leaves out, so that a missing kind of place is seen and not silently absent. On the first real walk
 * (docs/experiments.md, E64) the app said the city had no kindergarten: all 51 had been dropped for their older tag.
 */

/** Keys that usually mark something a person could go to. */
const PLACE_KEYS = [
  "amenity", "shop", "tourism", "leisure", "historic", "office", "craft", "healthcare", "education", "sport", "club",
  "railway", "public_transport", "natural", "man_made", "emergency",
];

/** Things with such a key that nobody asks to walk to: tracks and their parts, entrances, single trees, pipes. */
const NOT_PLACES = new Set([
  "amenity=parking_entrance", "natural=tree", "natural=tree_row", "public_transport=stop_position", "railway=tram_stop",
  "man_made=pipeline", "man_made=cutline", "man_made=dyke", "man_made=embankment", "emergency=emergency_ward_entrance",
]);
const RAIL_PLACES = new Set(["station", "halt", "platform"]);

export interface LostKind {
  /** For example "amenity=kindergarten". */
  tag: string;
  why: string;
  count: number;
  named: number;
  example: string | null;
}

export class LostPlaces {
  private readonly kinds = new Map<string, LostKind>();

  add(tags: Record<string, string>, why: string): void {
    const key = PLACE_KEYS.find((k) => tags[k] !== undefined && tags[k] !== "no");
    if (!key) return;
    const tag = `${key}=${tags[key]}`;
    if (NOT_PLACES.has(tag) || (key === "railway" && !RAIL_PLACES.has(tags[key]))) return;
    const id = `${tag} ${why}`;
    const kind = this.kinds.get(id) ?? { tag, why, count: 0, named: 0, example: null };
    kind.count++;
    if (tags.name) {
      kind.named++;
      kind.example ??= tags.name;
    }
    this.kinds.set(id, kind);
  }

  /** Most first. */
  list(): LostKind[] {
    return [...this.kinds.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }
}
