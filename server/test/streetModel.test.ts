import { test } from "node:test";
import assert from "node:assert/strict";
import {
  answerValue, categoryClue, chanceYes, numberClue, parseStreetTable, StreetChances, treeValue, type SavedModel, type TreeNode,
} from "../src/model/streetModel.js";

test("trees follow LightGBM's rules for missing values", () => {
  const split = (nan: "None" | "Zero" | "NaN", dl: boolean): TreeNode => ({ f: 0, t: 0.5, cat: false, nan, dl, yes: { v: 1 }, no: { v: 2 } });
  assert.equal(treeValue(split("NaN", true), [0.4]), 1);
  assert.equal(treeValue(split("NaN", true), [0.5]), 1, "equal to the threshold goes to yes");
  assert.equal(treeValue(split("NaN", true), [0.6]), 2);
  assert.equal(treeValue(split("NaN", true), [NaN]), 1, "missing follows default_left");
  assert.equal(treeValue(split("NaN", false), [NaN]), 2);
  assert.equal(treeValue(split("None", false), [NaN]), 1, "without a missing rule, missing counts as 0");
  assert.equal(treeValue(split("Zero", false), [0]), 2, "with the zero rule, 0 follows default_left");
  assert.equal(treeValue(split("Zero", false), [NaN]), 2);

  const cat: TreeNode = { f: 0, t: [1, 3], cat: true, nan: "NaN", dl: false, yes: { v: 1 }, no: { v: 2 } };
  assert.deepEqual([1, 3, 0, 2, NaN, -1].map((v) => treeValue(cat, [v])), [1, 1, 2, 2, 2, 2]);

  assert.ok(Math.abs(chanceYes([{ v: 0.5 }, { v: -0.5 }], []) - 0.5) < 1e-15, "chance = logistic of the sum of the trees");
});

test("table values are read like pandas", () => {
  assert.ok(Number.isNaN(numberClue("")));
  assert.ok(Number.isNaN(numberClue("NA")));
  assert.ok(Number.isNaN(numberClue("2;3")));
  assert.ok(Number.isNaN(numberClue("0x10")));
  assert.equal(numberClue("-1"), -1);
  assert.equal(numberClue("12.5"), 12.5);
  assert.equal(categoryClue("footway", ["footway", "path"]), 0);
  assert.ok(Number.isNaN(categoryClue("unknown", ["footway", "path"])));
  assert.ok(Number.isNaN(categoryClue("", ["footway"])));
  assert.deepEqual(["yes", "no", "both", "one_side", "none"].map(answerValue), [1, 0, 1, 1, 0]);
});

// A model with one own clue (highway) whose chance only depends on how many answered lit streets are within 100 m.
const radii = [100, 250, 500];
const nbClues = radii.flatMap((r) => [`nb${r}_n`, `nb${r}_yes`]);
const byLitNeighbours: TreeNode = { f: 2, t: 0.4, cat: false, nan: "NaN", dl: true, yes: { v: -1 }, no: { v: 1 } };
const question = { clues: ["highway", ...nbClues], trees: [byLitNeighbours] };
const model: SavedModel = {
  made: "test",
  learnedFrom: [],
  neighbourRadiiM: radii,
  categories: { highway: ["footway", "residential"] },
  questions: { lit: question, paved: question, sidewalk: question },
};

// Ways 1-3 40 m apart along a line, way 4 about 2 km away. Way 1 is answered unlit, the rest are unknown.
const d = 40 / 110_574;
const table = parseStreetTable(
  [
    "way_id,lat,lng,y_lit,y_paved,y_sidewalk,sidewalk_applies,highway",
    `1,${46.77},23.6,0,,,0,footway`,
    `2,${46.77 + d},23.6,,,,0,footway`,
    `3,${46.77 + 2 * d},23.6,,,,0,footway`,
    `4,${46.79},23.6,,,,0,residential`,
  ].join("\n"),
);

test("neighbour clues count the answered streets within each radius, never the street itself", () => {
  const c = new StreetChances(model, table);
  const x = c.clues(1, "lit"); // way 2
  assert.equal(x[0], 0, "highway footway");
  assert.deepEqual([...x.slice(1)], [1, 0, 1, 0, 1, 0]);
  const far = c.clues(3, "lit"); // way 4: nobody answered near it
  assert.deepEqual([...far.slice(1)].map((v) => (Number.isNaN(v) ? "nan" : v)), [0, "nan", 0, "nan", 0, "nan"]);
});

test("an answer changes the chances of the streets around it at once, as if it had been known from the start", () => {
  const c = new StreetChances(model, table);
  c.computeAll();
  assert.equal(c.chance(1, "lit"), null, "answered streets have no chance");
  assert.equal(c.chance(2, "lit"), 1 / (1 + Math.exp(1)));
  assert.equal(c.chance(3, "lit"), 1 / (1 + Math.exp(1)));
  assert.equal(c.chance(2, "sidewalk"), null, "no sidewalk question on a footway");

  const changed = c.answer(2, "lit", 1); // way 2 is lit: way 3's lit share within 100 m is now 1/2
  assert.equal(changed, 1, "only way 3 is unknown and within 500 m");
  assert.equal(c.chance(2, "lit"), null);
  assert.equal(c.chance(3, "lit"), 1 / (1 + Math.exp(-1)));

  const fresh = new StreetChances(model, table);
  fresh.setKnown(2, "lit", 1);
  fresh.computeAll();
  for (const w of [1, 2, 3, 4]) assert.equal(c.chance(w, "lit"), fresh.chance(w, "lit"));
  assert.equal(c.answer(99, "lit", 1), 0, "a way not in the table changes nothing");
});
