/**
 * The two place vocabularies the app searches: OSM kinds of place (iD
 * presets, maintained by OSM contributors) and Google place types.
 *
 * Each entry is compared through several texts, each embedded on its own, once
 * (npm run build:presets): its name, each alias (another name for the same
 * thing: Convenience Store, "Corner Shop"), and one line with the name and its
 * search terms ("Cafe — bistro, coffee, espresso"). An entry scores as its
 * closest text. Names on their own are not blurred by the other words ("store"
 * was closer to "Warehouse" than to "Shop — retailer, store"); terms stay in the
 * line because many name related but different things (Park lists
 * "playground", Drugstore lists "pharmacy").
 * Nothing in here is written by hand per kind of place.
 */
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { dot, embed, embeddingModel } from "./openai.js";
import googleTypes from "./data/googleTypes.json" with { type: "json" };

const require = createRequire(import.meta.url);
// PRESET_INDEX_DIR: another index, e.g. an older one to compare against in an evaluation.
const INDEX_DIR = process.env.PRESET_INDEX_DIR?.trim() || join(dirname(fileURLToPath(import.meta.url)), "..", "..", "data", "preset-index");

export interface VocabEntry {
  /** "amenity/cafe" for OSM, "cafe" for Google. */
  id: string;
  name: string;
  /** The texts compared on their own: the name, its aliases, and the line with its search terms. */
  words: string[];
  /** OSM tags of the preset; empty for Google types. */
  tags: Record<string, string>;
}

export interface Match {
  entry: VocabEntry;
  score: number;
}

interface RawPreset {
  tags: Record<string, string>;
  geometry: string[];
  searchable?: boolean;
}

/**
 * Building types (building=church, building=hospital, building=warehouse, ...) say what a building was built as,
 * not what is there now (OSM wiki, Key:building); the place itself has its own tag (amenity=place_of_worship,
 * amenity=hospital). Nobody walks to a building type, and choosing one found the wrong places (E30, E31), so they are
 * left out. "Historic Building" (historic=building) stays: it is a sight.
 */
export function isBuildingType(id: string): boolean {
  return /^building(\/|_part$|$)/.test(id);
}

/**
 * The kind's own OSM name, from its main tag: amenity=hospital -> "hospital", amenity=fast_food -> "fast food".
 * Some preset names differ from it ("Hospital Grounds"), and then a plain "hospital" was closer to "Hotel" (E35).
 * Only for a kind with a single tag; its sub-kinds keep their own names.
 */
export function tagWord(id: string, tags: Record<string, string>): string[] {
  // Only the main kind (one tag): sub-kinds (amenity=doctors + a speciality) would all share its word.
  if (Object.keys(tags).length !== 1) return [];
  const value = tags[id.split("/")[0]];
  return value && value !== "*" && value !== "yes" ? [value.replace(/_/g, " ")] : [];
}

/** Presets a person could go to: searchable, mapped as a point or an area, and not a building type. */
export function osmEntries(): VocabEntry[] {
  const presets = require("@openstreetmap/id-tagging-schema/dist/presets.json") as Record<string, RawPreset>;
  const en = require("@openstreetmap/id-tagging-schema/dist/translations/en.json") as {
    en: { presets: { presets: Record<string, { name?: string; terms?: string[] | string; aliases?: string[] | string }> } };
  };
  const strings = en.en.presets.presets;
  const list = (v: string[] | string | undefined): string[] =>
    Array.isArray(v) ? v : typeof v === "string" ? v.split(/[,\n]/).map((s) => s.trim()).filter(Boolean) : [];

  const out: VocabEntry[] = [];
  for (const [id, preset] of Object.entries(presets)) {
    if (preset.searchable === false) continue;
    if (isBuildingType(id)) continue;
    if (!preset.geometry.some((g) => g === "point" || g === "area")) continue;
    const name = strings[id]?.name;
    if (!name) continue;
    const aliases = list(strings[id]?.aliases);
    const others = [...aliases, ...list(strings[id]?.terms)];
    const line = others.length ? `${name} — ${others.join(", ")}` : null;
    const seen = new Set<string>();
    const words = [name, ...tagWord(id, preset.tags), ...aliases, ...(line ? [line] : [])].filter((w) => {
      const k = w.toLowerCase();
      return !seen.has(k) && seen.add(k);
    });
    out.push({ id, name, words, tags: preset.tags });
  }
  return out;
}

export function googleEntries(): VocabEntry[] {
  return googleTypes.types.map((t) => {
    const name = t.replace(/_/g, " ");
    return { id: t, name, words: [name], tags: {} };
  });
}

export interface VocabIndex {
  model: string;
  entries: VocabEntry[];
  /** One vector per word, the entries' words in order. */
  vectors: Float32Array[];
  /** For each vector, the index of its entry. */
  owner: number[];
}

const ownersOf = (entries: VocabEntry[]) => entries.flatMap((e, i) => e.words.map(() => i));

async function save(name: string, index: Omit<VocabIndex, "owner">): Promise<void> {
  await mkdir(INDEX_DIR, { recursive: true });
  const dims = index.vectors[0]?.length ?? 0;
  const flat = new Float32Array(index.vectors.length * dims);
  index.vectors.forEach((v, i) => flat.set(v, i * dims));
  await writeFile(join(INDEX_DIR, `${name}.json`), JSON.stringify({ model: index.model, dims, entries: index.entries }));
  await writeFile(join(INDEX_DIR, `${name}.f32`), Buffer.from(flat.buffer));
}

async function load(name: string): Promise<VocabIndex> {
  const meta = JSON.parse(await readFile(join(INDEX_DIR, `${name}.json`), "utf8")) as {
    model: string;
    dims: number;
    entries: VocabEntry[];
  };
  if (meta.model !== embeddingModel()) {
    throw new Error(`Index ${name} was built with ${meta.model}, but EMBEDDING_MODEL is ${embeddingModel()}. Run npm run build:presets.`);
  }
  const buf = await readFile(join(INDEX_DIR, `${name}.f32`));
  const flat = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  const count = meta.dims ? flat.length / meta.dims : 0;
  if (!meta.entries.every((e) => Array.isArray(e.words)) || count !== meta.entries.reduce((n, e) => n + e.words.length, 0)) {
    throw new Error(`Index ${name} has an older format. Run npm run build:presets.`);
  }
  const vectors = Array.from({ length: count }, (_, i) => flat.subarray(i * meta.dims, (i + 1) * meta.dims));
  return { model: meta.model, entries: meta.entries, vectors, owner: ownersOf(meta.entries) };
}

export async function buildIndexes(): Promise<{ osm: number; google: number }> {
  const model = embeddingModel();
  const osm = osmEntries();
  const google = googleEntries();
  await save("osm", { model, entries: osm, vectors: await embed(osm.flatMap((e) => e.words)) });
  await save("google", { model, entries: google, vectors: await embed(google.flatMap((e) => e.words)) });
  return { osm: osm.length, google: google.length };
}

let loaded: { osm: VocabIndex; google: VocabIndex } | null = null;

export async function indexes(): Promise<{ osm: VocabIndex; google: VocabIndex }> {
  loaded ??= { osm: await load("osm"), google: await load("google") };
  return loaded;
}

/** The k entries closest to the query, each scored by its closest word. */
export function search(index: Pick<VocabIndex, "entries" | "vectors" | "owner">, query: Float32Array, k: number): Match[] {
  const best = new Array<number>(index.entries.length).fill(-Infinity);
  index.vectors.forEach((v, i) => {
    const e = index.owner[i];
    best[e] = Math.max(best[e], dot(v, query));
  });
  return index.entries
    .map((entry, i) => ({ entry, score: best[i] }))
    .sort((a, b) => b.score - a.score)
    .slice(0, k);
}
