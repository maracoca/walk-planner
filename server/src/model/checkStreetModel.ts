/**
 * Checks that the server's street chances equal Python's (docs/experiments.md, E62).
 *
 *   npm run check:street-model
 *
 * For every city in data/models/street-model-check.json whose street table is here (data/ml/), works out the chances
 * of the listed streets with only OSM's answers known, as ml/09_save_model.ipynb did, and compares.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { loadStreetChances, MODEL_DIR, type ModelQuestion } from "./streetModel.js";

/** Largest difference accepted: rounding in the last digits of a sum of 100 trees. */
const TOLERANCE = 1e-9;

let check: Record<string, Record<ModelQuestion, Array<[number, number]>>>;
try {
  check = JSON.parse(await readFile(path.join(MODEL_DIR, "street-model-check.json"), "utf8"));
} catch {
  console.log("No saved street model to check (data/models/street-model-check.json): run ml/09_save_model.ipynb first.");
  process.exit(1);
}
let failed = false;
for (const [city, byQuestion] of Object.entries(check)) {
  const t = performance.now();
  const { chances, note } = await loadStreetChances(city);
  if (!chances) {
    console.log(`${city}: skipped, ${note}`);
    continue;
  }
  chances.computeAll();
  const secs = ((performance.now() - t) / 1000).toFixed(1);
  const parts: string[] = [];
  for (const [q, list] of Object.entries(byQuestion) as Array<[ModelQuestion, Array<[number, number]>]>) {
    let worst = 0, bad = 0, missing = 0;
    for (const [wayId, expected] of list) {
      const got = chances.chance(wayId, q);
      if (got === null) { missing++; continue; }
      const diff = Math.abs(got - expected);
      worst = Math.max(worst, diff);
      if (diff > TOLERANCE) bad++;
    }
    if (bad || missing) failed = true;
    parts.push(`${q} ${list.length} streets, largest difference ${worst.toExponential(1)}${bad ? `, ${bad} OFF` : ""}${missing ? `, ${missing} MISSING` : ""}`);
  }
  console.log(`${city} (${chances.size} streets, all chances in ${secs} s): ${parts.join("; ")}`);
}
console.log(failed ? "\nNOT the same as Python." : "\nSame as Python.");
process.exit(failed ? 1 : 0);
