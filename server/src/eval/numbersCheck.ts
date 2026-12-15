/**
 * How much do the plans depend on one assumed number? (docs/experiments.md, E39)
 * Changes one number from params.ts at a time, re-plans the same requests from saved answers only (no new searches),
 * and compares every plan with the plan made with today's value.
 *
 *   npm run eval:numbers -- --param ratingStarShareOfWalk [--values 0,0.3] [--limit N]
 *
 * Requests: the 44 dev cases plus the 44 × 3 variants of E36 (176 plans), as in E38.
 * Saved to eval/runs/<date>_numbers-<param>.json, names and numbers only, no coordinates
 * (some dev cases start at a private location).
 */
import "dotenv/config";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import type { EvalCase, LocationSpec } from "./cases.js";
import { checkPlan } from "./planRules.js";
import { VARIANTS, variantBudget } from "./variants.js";

process.env.API_CACHE = "replay";
const { loadCity } = await import("../data/cityStore.js");
const { understand } = await import("../understand/understand.js");
const { planWalk } = await import("../planning/planWalk.js");
const { PARAMS } = await import("../params.js");

/** The numbers this check varies, and the values tried (today's value is always added). */
const RANGES: Record<string, number[]> = {
  ratingStarShareOfWalk: [0, 0.05, 0.1, 0.2, 0.3, 0.5, 0.7],
  ratingReferenceFromBudget: [0, 1],
  ratingPriorReviews: [10, 25, 50, 100, 200],
  kindRatingPriorPlaces: [1, 2, 5, 10, 20, 1e12],
  optionalShareOfSpareTime: [0, 0.1, 0.2, 0.3, 0.5, 1],
  wishConfirmedBonusMinutes: [0, 2.5, 5, 10, 15],
  candidatesByRating: [0, 2, 4, 6, 8],
  stayBriefMinutes: [2, 5, 10],
  stayShortMinutes: [5, 10, 15, 20],
  stayMediumMinutes: [20, 30, 45],
  stayLongMinutes: [45, 60, 90],
  paceQuickFactor: [0.3, 0.5, 0.7],
  paceLongFactor: [1.25, 1.5, 2],
  jointPreferenceStrength: [0.5, 0.6, 0.8, 0.9, 1],
  preferenceMaxExtraPercent: [0, 5, 20, 30, 50, 1000],
};
/** Numbers used when the sentence is read (stays), not when planning: for these the sentence is read again per value. */
const READ_TIME = new Set(["stayBriefMinutes", "stayShortMinutes", "stayMediumMinutes", "stayLongMinutes", "paceQuickFactor", "paceLongFactor", "stayStepMinutes"]);

function arg(name: string): string | null {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] ?? null : null;
}
const param = arg("--param") ?? "";
if (!(param in RANGES)) throw new Error(`--param must be one of: ${Object.keys(RANGES).join(", ")}`);
const p = PARAMS[param as keyof typeof PARAMS];
const today = p.value;
const values = [...new Set([today, ...(arg("--values")?.split(",").map(Number) ?? RANGES[param])])].sort((a, b) => a - b);
const limit = arg("--limit") ? Number(arg("--limit")) : Infinity;

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const cases: EvalCase[] = JSON.parse(await readFile(join(REPO_ROOT, "eval", "dev.json"), "utf8"));
const city = await loadCity("cluj-napoca");

type Loc = { text: string } | { lat: number; lng: number; label?: string };
const toLoc = (l: LocationSpec): Loc => (typeof l === "string" ? { text: l } : l);
const label = (l: LocationSpec) => (typeof l === "string" ? l : l.label ?? null);
interface Run { id: string; request: string; origin: Loc; destination: Loc; labels: { origin: string | null; destination: string | null }; budgetMinutes: number | null; departAt: string }
const runs: Run[] = [];
for (const c of cases) {
  runs.push({ id: c.id, request: c.request, origin: toLoc(c.origin), destination: toLoc(c.destination), labels: { origin: label(c.origin), destination: label(c.destination) }, budgetMinutes: c.budgetMinutes, departAt: c.departAt });
  for (const v of VARIANTS) {
    runs.push({ id: `${c.id}|${v.id}`, request: c.request, origin: v.origin, destination: v.destination, labels: { origin: v.origin.label, destination: v.destination.label }, budgetMinutes: variantBudget(c.budgetMinutes, v), departAt: v.departAt });
  }
}
const chosenRuns = runs.slice(0, limit);

interface Outcome {
  /** Stops in walking order; `key` tells places apart (name + position), only `name` is saved. */
  stops: Array<{ key: string; name: string | null; rating: number | null; ratingCount: number | null }>;
  walkMinutes: number;
  shortestWalkMinutes: number;
  /** Street preferences: share of the walk on good and on bad streets, averaged over the requested properties. */
  street: { good: number; bad: number } | null;
  broken: string[];
  error: string | null;
}

async function planOnce(r: Run, u: Awaited<ReturnType<typeof understand>>): Promise<Outcome> {
  const req = { origin: r.origin, destination: r.destination, budgetMinutes: r.budgetMinutes, departAt: r.departAt, items: u.items, street: u.street };
  try {
    const plan = await planWalk(city, req);
    return {
      stops: plan.stops.map((s) => ({ key: `${s.name}|${s.lat.toFixed(5)},${s.lng.toFixed(5)}`, name: s.name, rating: s.rating, ratingCount: s.ratingCount })),
      walkMinutes: plan.totals.walkMinutes,
      shortestWalkMinutes: plan.totals.shortestWalkMinutes,
      street: plan.coverage.length
        ? { good: plan.coverage.reduce((a, c) => a + c.goodPercent, 0) / plan.coverage.length, bad: plan.coverage.reduce((a, c) => a + c.badPercent, 0) / plan.coverage.length }
        : null,
      broken: checkPlan(u.items, u.street, plan).map((v) => v.rule),
      error: null,
    };
  } catch (e) {
    return { stops: [], walkMinutes: NaN, shortestWalkMinutes: NaN, street: null, broken: [], error: e instanceof Error ? e.message : String(e) };
  }
}

const t0 = performance.now();
const results: Array<{ id: string; byValue: Record<string, Outcome> }> = [];
for (const [k, r] of chosenRuns.entries()) {
  const byValue: Record<string, Outcome> = {};
  let u: Awaited<ReturnType<typeof understand>> | null = null;
  try {
    u = await understand(r.request.trim(), r.labels);
  } catch (e) {
    const err = e instanceof Error ? e.message : String(e);
    for (const v of values) byValue[v] = { stops: [], walkMinutes: NaN, shortestWalkMinutes: NaN, street: null, broken: [], error: err };
  }
  if (u) {
    for (const v of values) {
      p.value = v;
      try {
        const uv = READ_TIME.has(param) ? await understand(r.request.trim(), r.labels) : u;
        byValue[v] = await planOnce(r, uv);
      } finally {
        p.value = today;
      }
    }
  }
  results.push({ id: r.id, byValue });
  if ((k + 1) % 20 === 0) console.log(`  ${k + 1}/${chosenRuns.length} (${((performance.now() - t0) / 1000).toFixed(0)} s)`);
}

// Compare every value with today's.
const same = (a: Outcome, b: Outcome) => JSON.stringify(a.stops.map((s) => s.key)) === JSON.stringify(b.stops.map((s) => s.key));
const ratedStops = (o: Outcome) => o.stops.filter((s) => s.rating != null);
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const summary = values.map((v) => {
  const ok = results.filter((r) => !r.byValue[v].error && !r.byValue[today].error);
  const changed = ok.filter((r) => !same(r.byValue[v], r.byValue[today]));
  const stops = ok.flatMap((r) => r.byValue[v].stops);
  const rated = ok.flatMap((r) => ratedStops(r.byValue[v]));
  return {
    value: v,
    plans: ok.length,
    errors: results.length - ok.length,
    changed: changed.length,
    fewerStops: ok.filter((r) => r.byValue[v].stops.length < r.byValue[today].stops.length).length,
    moreStops: ok.filter((r) => r.byValue[v].stops.length > r.byValue[today].stops.length).length,
    walkMinutes: ok.reduce((s, r) => s + r.byValue[v].walkMinutes, 0),
    walkChangeInChanged: mean(changed.map((r) => r.byValue[v].walkMinutes - r.byValue[today].walkMinutes)),
    stops: stops.length,
    ratedStops: rated.length,
    meanRating: mean(rated.map((s) => s.rating!)),
    meanReviews: mean(rated.map((s) => s.ratingCount ?? 0)),
    // Plans with street preferences: mean share of good / bad streets, and walk over the shortest walk (no stops only).
    streetPlans: ok.filter((r) => r.byValue[v].street).length,
    streetGood: mean(ok.filter((r) => r.byValue[v].street).map((r) => r.byValue[v].street!.good)),
    streetBad: mean(ok.filter((r) => r.byValue[v].street).map((r) => r.byValue[v].street!.bad)),
    directExtraPercent: mean(
      ok.filter((r) => r.byValue[v].street && r.byValue[v].stops.length === 0).map((r) => 100 * (r.byValue[v].walkMinutes / r.byValue[v].shortestWalkMinutes - 1)),
    ),
    plansBreakingRules: ok.filter((r) => r.byValue[v].broken.length > 0).length,
  };
});

const f = (x: number, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : "-");
console.log(`\n${param} (today ${today}); ${results.length} plans per value, ${((performance.now() - t0) / 1000).toFixed(0)} s`);
console.log("  value   other stops  fewer  more  walk min  Δwalk in changed  rated stops  mean ★  mean reviews  rules broken  errors");
for (const s of summary) {
  console.log(
    `  ${String(s.value === 1e12 ? "∞" : s.value).padEnd(6)}${s.value === today ? "*" : " "} ${String(s.changed).padStart(11)}  ${String(s.fewerStops).padStart(5)}  ${String(s.moreStops).padStart(4)}  ${String(s.walkMinutes).padStart(8)}  ${f(s.walkChangeInChanged).padStart(16)}  ${`${s.ratedStops}/${s.stops}`.padStart(11)}  ${f(s.meanRating, 2).padStart(6)}  ${f(s.meanReviews, 0).padStart(12)}  ${String(s.plansBreakingRules).padStart(12)}  ${String(s.errors).padStart(6)}`,
  );
}
if (summary.some((s) => s.streetPlans > 0)) {
  console.log("\n  value    street plans  good %  bad %  extra walk % (no stops)");
  for (const s of summary) console.log(`  ${String(s.value).padEnd(6)}${s.value === today ? "*" : " "} ${String(s.streetPlans).padStart(12)}  ${f(s.streetGood).padStart(6)}  ${f(s.streetBad).padStart(5)}  ${f(s.directExtraPercent).padStart(9)}`);
}
const firstError = results.find((r) => Object.values(r.byValue).some((o) => o.error));
if (firstError) console.log(`  first error (${firstError.id}): ${Object.values(firstError.byValue).find((o) => o.error)!.error}`);

const d = new Date();
const z = (n: number) => String(n).padStart(2, "0");
const file = join(REPO_ROOT, "eval", "runs", `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}_${z(d.getHours())}-${z(d.getMinutes())}-${z(d.getSeconds())}_numbers-${param}.json`);
await mkdir(dirname(file), { recursive: true });
const strip = (o: Outcome) => ({ ...o, stops: o.stops.map(({ key: _k, ...s }) => s) });
await writeFile(
  file,
  JSON.stringify({ meta: { param, today, values, plans: results.length }, summary, results: results.map((r) => ({ id: r.id, byValue: Object.fromEntries(Object.entries(r.byValue).map(([v, o]) => [v, strip(o)])) })) }, null, 1) + "\n",
);
console.log(`Saved ${file}`);
