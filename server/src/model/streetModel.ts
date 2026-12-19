/**
 * The learned street model in the server: for every street the map says nothing about, the chance that it is lit,
 * paved or has a sidewalk (docs/experiments.md, E61-E62).
 *
 * The models are learned in Python (ml/09_save_model.ipynb) and saved to data/models/street-model.json: LightGBM
 * trees, the clue names and the category lists. The street's own clues are read from the same street table the
 * models learned from (data/ml/<city>-streets.csv, `npm run export:streets -- <city>`), so the server uses exactly the
 * training clues. Neighbour clues (share of answered streets within 100/250/500 m that are lit/paved/have a sidewalk)
 * come from every answered street of the city: OSM's answers in the table plus the app users' answers, which are
 * added as they arrive (answer), so the chances of the streets around an answered one change at once.
 *
 * `npm run check:street-model` checks that the chances here equal Python's (data/models/street-model-check.json).
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { splitCsvLine } from "../data/lampInventory.js";

export const MODEL_DIR = fileURLToPath(new URL("../../data/models/", import.meta.url));
export const TABLE_DIR = fileURLToPath(new URL("../../data/ml/", import.meta.url));

export type ModelQuestion = "lit" | "paved" | "sidewalk";
export const MODEL_QUESTIONS: ModelQuestion[] = ["lit", "paved", "sidewalk"];

// The saved model

interface Leaf { v: number }
interface Split {
  /** Clue number. */
  f: number;
  /** Threshold (value <= t goes to yes), or for a category clue the category numbers that go to yes. */
  t: number | number[];
  cat: boolean;
  /** LightGBM's missing-value rule for this split. */
  nan: "None" | "Zero" | "NaN";
  /** Missing values go to yes. */
  dl: boolean;
  yes: TreeNode;
  no: TreeNode;
}
export type TreeNode = Leaf | Split;

export interface SavedModel {
  made: string;
  learnedFrom: string[];
  neighbourRadiiM: number[];
  /** The values each text clue takes; a value's number is its place in the list. */
  categories: Record<string, string[]>;
  questions: Record<ModelQuestion, { clues: string[]; trees: TreeNode[] }>;
}

/** The leaf value a tree gives clue values x, with LightGBM's rules for missing values (NaN). */
export function treeValue(tree: TreeNode, x: ArrayLike<number>): number {
  let n = tree;
  while (!("v" in n)) {
    let v = x[n.f];
    if (n.cat) {
      // Categories: a missing or negative value never matches.
      n = !Number.isNaN(v) && v >= 0 && (n.t as number[]).includes(Math.trunc(v)) ? n.yes : n.no;
      continue;
    }
    if (Number.isNaN(v) && n.nan !== "NaN") v = 0;
    if ((n.nan === "Zero" && Math.abs(v) <= 1e-35) || (n.nan === "NaN" && Number.isNaN(v))) {
      n = n.dl ? n.yes : n.no;
      continue;
    }
    n = v <= (n.t as number) ? n.yes : n.no;
  }
  return n.v;
}

/** Chance of yes: the trees' sum through the logistic function (LightGBM's "binary sigmoid:1"). */
export function chanceYes(trees: TreeNode[], x: ArrayLike<number>): number {
  let raw = 0;
  for (const t of trees) raw += treeValue(t, x);
  return 1 / (1 + Math.exp(-raw));
}

// Reading the street table the way pandas does (read_csv, then pd.to_numeric / pd.Categorical in ml/streets.py)

/** Strings pandas.read_csv reads as missing by default. */
const PANDAS_NA = new Set(["", "#N/A", "#N/A N/A", "#NA", "-1.#IND", "-1.#QNAN", "-NaN", "-nan", "1.#IND", "1.#QNAN", "<NA>", "N/A", "NA", "NULL", "NaN", "None", "n/a", "nan", "null"]);
const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

export function numberClue(s: string | undefined): number {
  if (s === undefined || PANDAS_NA.has(s)) return NaN;
  const t = s.trim();
  return NUMBER.test(t) ? Number(t) : NaN;
}

export function categoryClue(s: string | undefined, values: string[]): number {
  if (s === undefined || PANDAS_NA.has(s)) return NaN;
  const i = values.indexOf(s);
  return i < 0 ? NaN : i;
}

// The city's streets

/** Metres per degree, as in ml/streets.py (xy_m). */
const M_PER_DEG_LNG = 111_320;
const M_PER_DEG_LAT = 110_574;
const CELL_M = 100;

export interface StreetTable {
  header: string[];
  rows: string[][];
}

export function parseStreetTable(text: string): StreetTable {
  const lines = text.split(/\r?\n/).filter((l) => l !== "");
  return { header: splitCsvLine(lines[0], ","), rows: lines.slice(1).map((l) => splitCsvLine(l, ",")) };
}

/** What an app answer means for the model: 1 yes, 0 no. "one_side" counts as having a sidewalk. */
export function answerValue(value: string): 0 | 1 {
  return value === "no" || value === "none" ? 0 : 1;
}

export class StreetChances {
  readonly size: number;
  private readonly wayIds: Float64Array;
  private readonly row = new Map<number, number>();
  private readonly x: Float64Array;
  private readonly y: Float64Array;
  /** The street's own clues, `ownCount` per street. */
  private readonly own: Float64Array;
  private readonly ownCount: number;
  /** Per question: -2 not a question for this street, -1 unknown, 0 no, 1 yes. */
  private readonly known: Record<ModelQuestion, Int8Array>;
  /** Per question: the chance of yes for unknown streets, NaN otherwise. */
  private readonly chances: Record<ModelQuestion, Float64Array>;
  private readonly cells = new Map<number, number[]>();
  private readonly reach: number;

  constructor(private readonly model: SavedModel, table: StreetTable) {
    const col = (name: string) => {
      const i = table.header.indexOf(name);
      if (i < 0) throw new Error(`The street table has no column "${name}". Export it again (npm run export:streets).`);
      return i;
    };
    const rows = table.rows;
    this.size = rows.length;
    this.wayIds = new Float64Array(this.size);
    const lat = new Float64Array(this.size), lng = new Float64Array(this.size);
    const [cWay, cLat, cLng] = [col("way_id"), col("lat"), col("lng")];
    let latSum = 0;
    rows.forEach((r, i) => {
      this.wayIds[i] = Number(r[cWay]);
      this.row.set(this.wayIds[i], i);
      lat[i] = Number(r[cLat]);
      lng[i] = Number(r[cLng]);
      latSum += lat[i];
    });
    // Metres as in ml/09_save_model.ipynb: x scaled by the cosine of the mean latitude of the city's streets.
    const cos = Math.cos(((latSum / Math.max(1, this.size)) * Math.PI) / 180);
    this.x = lng.map((v) => v * M_PER_DEG_LNG * cos);
    this.y = lat.map((v) => v * M_PER_DEG_LAT);

    // Own clues: every question's model uses the same own clues first, then the neighbour clues.
    const clues = model.questions.lit.clues;
    const ownNames = clues.filter((c) => !/^nb\d+_/.test(c));
    for (const q of MODEL_QUESTIONS) {
      const names = model.questions[q].clues;
      if (names.slice(0, ownNames.length).join() !== ownNames.join()) throw new Error(`Model "${q}" has other clues than "lit".`);
      if (names.slice(ownNames.length).join() !== this.neighbourNames().join()) throw new Error(`Model "${q}": unexpected neighbour clues.`);
    }
    this.ownCount = ownNames.length;
    this.own = new Float64Array(this.size * this.ownCount);
    const ownCols = ownNames.map(col);
    rows.forEach((r, i) => {
      ownNames.forEach((name, k) => {
        const s = r[ownCols[k]];
        const cats = model.categories[name];
        this.own[i * this.ownCount + k] = cats ? categoryClue(s, cats) : numberClue(s);
      });
    });

    const applies = col("sidewalk_applies");
    const answerCol: Record<ModelQuestion, number> = { lit: col("y_lit"), paved: col("y_paved"), sidewalk: col("y_sidewalk") };
    this.known = {} as Record<ModelQuestion, Int8Array>;
    this.chances = {} as Record<ModelQuestion, Float64Array>;
    for (const q of MODEL_QUESTIONS) {
      const k = new Int8Array(this.size);
      rows.forEach((r, i) => {
        const a = numberClue(r[answerCol[q]]);
        k[i] = q === "sidewalk" && numberClue(r[applies]) !== 1 ? -2 : a === 1 ? 1 : a === 0 ? 0 : -1;
      });
      this.known[q] = k;
      this.chances[q] = new Float64Array(this.size).fill(NaN);
    }

    for (let i = 0; i < this.size; i++) {
      const key = this.cellKey(Math.floor(this.x[i] / CELL_M), Math.floor(this.y[i] / CELL_M));
      const list = this.cells.get(key);
      if (list) list.push(i);
      else this.cells.set(key, [i]);
    }
    this.reach = Math.ceil(Math.max(...model.neighbourRadiiM) / CELL_M);
  }

  private neighbourNames(): string[] {
    return this.model.neighbourRadiiM.flatMap((r) => [`nb${r}_n`, `nb${r}_yes`]);
  }

  private cellKey(cx: number, cy: number): number {
    return (cx + 1e6) * 4e6 + (cy + 2e6);
  }

  /** Calls fn for every street within the largest radius of street i (cells around it; the caller checks distances). */
  private eachNear(i: number, fn: (j: number, d2: number) => void) {
    const cx = Math.floor(this.x[i] / CELL_M), cy = Math.floor(this.y[i] / CELL_M);
    for (let a = cx - this.reach; a <= cx + this.reach; a++) {
      for (let b = cy - this.reach; b <= cy + this.reach; b++) {
        const list = this.cells.get(this.cellKey(a, b));
        if (!list) continue;
        for (const j of list) {
          const dx = this.x[j] - this.x[i], dy = this.y[j] - this.y[i];
          fn(j, dx * dx + dy * dy);
        }
      }
    }
  }

  /** The clues of street i for question q: its own, then the neighbour clues from the answered streets. */
  clues(i: number, q: ModelQuestion): Float64Array {
    const radii = this.model.neighbourRadiiM;
    const x = new Float64Array(this.ownCount + 2 * radii.length);
    x.set(this.own.subarray(i * this.ownCount, (i + 1) * this.ownCount));
    const n = new Array<number>(radii.length).fill(0), yes = new Array<number>(radii.length).fill(0);
    const r2 = radii.map((r) => r * r);
    const known = this.known[q];
    this.eachNear(i, (j, d2) => {
      if (j === i || known[j] < 0) return;
      for (let k = 0; k < radii.length; k++) {
        if (d2 <= r2[k]) {
          n[k]++;
          yes[k] += known[j];
        }
      }
    });
    radii.forEach((_, k) => {
      x[this.ownCount + 2 * k] = n[k];
      x[this.ownCount + 2 * k + 1] = n[k] > 0 ? yes[k] / n[k] : NaN;
    });
    return x;
  }

  private compute(i: number, q: ModelQuestion) {
    this.chances[q][i] = this.known[q][i] === -1 ? chanceYes(this.model.questions[q].trees, this.clues(i, q)) : NaN;
  }

  /** Works out the chance of every unknown street (once, at server start). */
  computeAll() {
    for (const q of MODEL_QUESTIONS) for (let i = 0; i < this.size; i++) this.compute(i, q);
  }

  /** Chance of yes for an unknown street; null when the street is answered, not in the table or not a question for it. */
  chance(wayId: number, q: ModelQuestion): number | null {
    const i = this.row.get(wayId);
    if (i === undefined) return null;
    const p = this.chances[q][i];
    return Number.isNaN(p) ? null : p;
  }

  /** Adds an answer (1 yes, 0 no) without working out the chances again (for loading saved answers before computeAll). */
  setKnown(wayId: number, q: ModelQuestion, value: 0 | 1): boolean {
    const i = this.row.get(wayId);
    if (i === undefined || this.known[q][i] === -2) return false;
    this.known[q][i] = value;
    this.chances[q][i] = NaN;
    return true;
  }

  /** Adds an answer and works out again the chances of the unknown streets within the largest radius. Returns how many changed. */
  answer(wayId: number, q: ModelQuestion, value: 0 | 1): number {
    if (!this.setKnown(wayId, q, value)) return 0;
    const i = this.row.get(wayId)!;
    const max2 = Math.max(...this.model.neighbourRadiiM) ** 2;
    let changed = 0;
    this.eachNear(i, (j, d2) => {
      if (j !== i && d2 <= max2 && this.known[q][j] === -1) {
        this.compute(j, q);
        changed++;
      }
    });
    return changed;
  }
}

/** The saved model and the city's street table, or null (with the reason) when either is missing. */
export async function loadStreetChances(cityId: string, modelDir = MODEL_DIR, tableDir = TABLE_DIR): Promise<{ chances: StreetChances | null; note: string }> {
  let model: SavedModel;
  try {
    model = JSON.parse(await readFile(path.join(modelDir, "street-model.json"), "utf8"));
  } catch {
    return { chances: null, note: "no saved street model (run ml/09_save_model.ipynb)" };
  }
  let text: string;
  try {
    text = await readFile(path.join(tableDir, `${cityId}-streets.csv`), "utf8");
  } catch {
    return { chances: null, note: `no street table (npm run export:streets -- ${cityId})` };
  }
  const chances = new StreetChances(model, parseStreetTable(text));
  return { chances, note: `model of ${model.made}, ${chances.size} streets` };
}
