/**
 * npm run check:places -- <city>
 *
 * After a city build: prints what was left out and why, and checks that the city has each everyday kind of place
 * (everydayPlaces.ts). Fails when one is missing: either the city really has none, or the app lost it.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { cityDir, loadCity } from "./cityStore.js";
import { EVERYDAY_PLACES } from "./everydayPlaces.js";
import type { LostKind } from "./lostPlaces.js";
import { PresetMatcher } from "./presetMatcher.js";

const id = process.argv[2];
if (!id) {
  console.error("Usage: npm run check:places -- <city-id>");
  process.exit(1);
}
const city = await loadCity(id);
const meta = JSON.parse(await readFile(path.join(cityDir(id), "meta.json"), "utf8")) as { stats: { lostPlaces?: LostKind[] } };
const lost = meta.stats.lostPlaces;
if (!lost) console.log(`${id} was built before left-out places were recorded: npm run build:city -- ${id}`);
else {
  console.log(`Left out of ${city.config.name} (${lost.reduce((n, k) => n + k.count, 0)} elements):`);
  for (const k of lost) console.log(`  ${String(k.count).padStart(4)}  ${k.tag}  (${k.why}${k.example ? `; e.g. ${k.example}` : ""})`);
}

const matcher = PresetMatcher.fromSchema();
const missing: string[] = [];
const counts = EVERYDAY_PLACES.map(({ what, tags }) => {
  const matched = matcher.match(tags, ["point"])!;
  const kind = matcher.current(matched, tags);
  const n = kind ? city.placesMatching(kind.tags).length : 0;
  if (n === 0) missing.push(what);
  return `${what} ${n}`;
});
console.log(`\nEveryday places: ${counts.join(", ")}`);
if (missing.length) {
  console.error(`\nNone found: ${missing.join(", ")}. If the city does have them, look for their tag in the list above.`);
  process.exit(1);
}
console.log(`All ${EVERYDAY_PLACES.length} kinds are there.`);
